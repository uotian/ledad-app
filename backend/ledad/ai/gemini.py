import asyncio
import base64
import json
from datetime import UTC, datetime, timedelta

from google import genai
from google.genai import types
from pydantic_core import from_json

from ..errors import AppError
from .audio import wav_bytes, wav_duration
from .outputs import NAME_PROBABILITY_INSTRUCTIONS, NameProbability

LANGUAGE_CODES = {"ja": "ja-JP", "en": "en-US", "zh": "cmn-Hans-CN", "fr": "fr-FR"}


def record_interaction(record, response):
    record.model = response.model or record.model
    record.provider_request_id = response.id or None
    if response.usage:
        for target, source in [
            ("input_tokens", "total_input_tokens"),
            ("output_tokens", "total_output_tokens"),
            ("total_tokens", "total_tokens"),
            ("cached_tokens", "total_cached_tokens"),
            ("reasoning_tokens", "total_thought_tokens"),
        ]:
            setattr(record, target, getattr(response.usage, source, None))


class GeminiProvider:
    def __init__(self, config, usage):
        self.config, self.usage = config, usage

    def client(self, api_version="v1"):
        if self.config.base_url():
            raise AppError("カスタム接続先の使用中はGeminiを利用できません。")
        if not self.config.gemini_key:
            raise AppError("設定からGemini APIキーを登録してください。")
        return genai.Client(
            api_key=self.config.gemini_key,
            http_options=types.HttpOptions(
                api_version=api_version,
                timeout=60000,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )

    @staticmethod
    def interactions(client):
        resource = client.interactions
        # google-genai 2.28 maps the single-attempt setting to one *retry* for
        # Interactions, unlike auth_tokens. Disable it here so retry_transient
        # owns every attempt, deadline and usage record. SDK HTTP tests guard this.
        resource.sdk_configuration.retry_config.max_retries = 0
        return resource

    async def live_token(self, session, vocabulary):
        model = self.config.stt_model
        # This camel-case config is consumed by the browser's Google GenAI SDK.
        config = {
            "responseModalities": ["TEXT"],
            "realtimeInputConfig": {
                "automaticActivityDetection": {
                    "disabled": False,
                    "silenceDurationMs": session.settings.vad_silence_ms,
                }
            },
            "inputAudioTranscription": {
                "languageCodes": [LANGUAGE_CODES[session.settings.language]],
                **({"customVocabulary": vocabulary} if vocabulary else {}),
            },
        }
        now = datetime.now(UTC)
        async with self.usage.measured("gemini", "live_token", model, session.id) as record:
            request = {
                "uses": 1,
                "expire_time": now + timedelta(minutes=30),
                "new_session_expire_time": now + timedelta(minutes=1),
                "live_connect_constraints": {"model": model, "config": config},
            }
            self.usage.capture(record, request={"config": request})
            async with self.client("v1beta").aio as client:
                token = await client.auth_tokens.create(config=request)
            self.usage.capture(
                record, response={**token.model_dump(mode="json"), "name": "[redacted]"}
            )
            if not token.name:
                raise AppError("聞き取り用の接続を準備できませんでした。再試行してください。", 502)
        usage = self.usage.new("gemini", "live_transcription", model, session.id)
        self.usage.save(usage)
        self.usage.capture(usage, request={"model": model, "config": config})
        return {"token": token.name, "model": model, "config": config, "usageId": usage.id}

    async def speech(self, session_id, text, language, voice):
        async with self.usage.measured(
            "gemini", "speech", self.config.tts_model, session_id
        ) as record:
            record.input_characters = len(text)
            request = dict(
                model=self.config.tts_model,
                input=[
                    {
                        "type": "user_input",
                        "content": [
                            {
                                "type": "text",
                                "text": text,
                                "annotations": [
                                    {
                                        "type": "speech_metadata",
                                        "style": f"{ {'ja': '日本語', 'en': 'English', 'zh': '普通话', 'fr': 'Français'}[language] }。落ち着いた明瞭な会議の発言。入力された文章をそのまま読む。",
                                    }
                                ],
                            }
                        ],
                    }
                ],
                response_format={"type": "audio"},
                generation_config={"speech_config": [{"voice": voice}]},
                store=False,
                timeout=60,
            )
            self.usage.capture(record, request={k: v for k, v in request.items() if k != "timeout"})
            try:
                async with asyncio.timeout(60), self.client("v1beta").aio as client:
                    response = await self.interactions(client).create(**request)
                self.usage.capture(record, response=response)

            except TimeoutError:
                raise AppError(
                    "音声生成が60秒以内に完了しませんでした。接続を確認し、「再開」で再試行してください。",
                    504,
                ) from None
            record_interaction(record, response)
            audio = response.output_audio
            if not audio or not audio.data:
                raise AppError(
                    "音声を生成できませんでした。内容を短くして再試行してください。", 502
                )
            data = base64.b64decode(audio.data)
            record.audio_output_seconds = wav_duration(data)
            return data, audio.mime_type or "audio/wav"

    async def transcribe(self, pcm, language, vocabulary, record):
        request = dict(
            model=record.model,
            input=[
                {
                    "type": "audio",
                    "data": base64.b64encode(wav_bytes(pcm)).decode(),
                    "mime_type": "audio/wav",
                }
            ],
            generation_config={
                "transcription_config": {
                    "language_codes": [LANGUAGE_CODES[language]],
                    "mode": "smart",
                    **({"custom_vocabulary": vocabulary} if vocabulary else {}),
                }
            },
            store=False,
            timeout=60,
        )
        self.usage.capture(record, request={k: v for k, v in request.items() if k != "timeout"})
        async with self.client("v1beta").aio as client:
            response = await self.interactions(client).create(**request)
        self.usage.capture(record, response=response)
        record_interaction(record, response)
        return response.output_text or ""


    async def name_probability(self, session_id, text, names):
        if not names:
            return {"probability": None}
        return await self.structured(
            NameProbability, "name_probability",
            NAME_PROBABILITY_INSTRUCTIONS + " 本人への言及の確からしさを0〜1のprobabilityで推定する。",
            {"names": names, "text": text}, session_id,
        )

    async def structured(
        self, schema, name, instructions, data, session_id,
        stable_keys=None, history_key=None, include_usage_id=False, content=None, on_text=None,
    ):
        model = (self.config.gemini_consultation_model if name == "meeting_consultation"
                 else self.config.gemini_model)
        inputs = [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}]
        if content is not None:
            inputs = []
            for item in content:
                if item["type"] == "input_text":
                    inputs.append({"type": "text", "text": item["text"]})
                elif item["type"] in ("input_image", "input_file"):
                    url = item["image_url"] if item["type"] == "input_image" else item["file_data"]
                    header, encoded = url.split(",", 1)
                    inputs.append({
                        "type": "image" if item["type"] == "input_image" else "document",
                        "mime_type": header.removeprefix("data:").removesuffix(";base64"),
                        "data": encoded,
                    })
                else:
                    raise AppError("資料の入力形式に対応していません。")
        timeout = 180 if name == "document_preparation" else 120 if name == "meeting_analyze" else 60
        request = {
            "model": model, "system_instruction": instructions, "input": inputs,
            "response_format": {"type": "text", "mime_type": "application/json",
                                "schema": schema.model_json_schema(by_alias=True)},
            "store": False,
        }
        if name == "meeting_consultation" and on_text is not None:
            request["stream"] = True
        async with self.usage.measured("gemini", name, model, session_id) as record:
            self.usage.capture(record, request=request)
            async with asyncio.timeout(timeout), self.client().aio as client:
                response = await self.interactions(client).create(**request, timeout=timeout)
                if request.get("stream"):
                    stream, response = response, None
                    partial, previous = "", ""
                    async with stream:
                        async for event in stream:
                            if event.event_type == "step.delta" and event.delta.type == "text":
                                partial += event.delta.text or ""
                                if len(partial) > 1_200_000:
                                    raise AppError("AIの回答が長すぎます。", 502)
                                try:
                                    value = from_json(partial, allow_partial="trailing-strings")
                                except ValueError:
                                    continue
                                text = value.get("reply", "") if isinstance(value, dict) else ""
                                if isinstance(text, str) and text != previous:
                                    await on_text(text)
                                    previous = text
                            elif event.event_type == "interaction.completed":
                                response = event.interaction
                                break
                            elif event.event_type == "error":
                                raise AppError("AIの回答を受信できませんでした。", 502)
                    if response is None:
                        raise AppError("AIの回答が途中で切れました。再試行してください。", 502)
                    output = partial
                else:
                    output = response.output_text
            self.usage.capture(record, response={"interaction": response, "outputText": output})
            record_interaction(record, response)
            try:
                if response.status != "completed" or not output:
                    raise ValueError("Incomplete AI response")
                result = schema.model_validate_json(output).wire()
                return {**result, "usageId": record.id} if include_usage_id else result
            except ValueError:
                raise AppError(
                    "AIが回答を完成できませんでした。指示を短くするか、内容を確認して再試行してください。",
                    502,
                ) from None
