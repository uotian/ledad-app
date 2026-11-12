from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest

from ledad.errors import AppError
from ledad.meeting.pricing import create_pricing_snapshot, estimate_usd
from ledad.storage.files import compact


def fake_client(provider, response):
    client = AsyncMock()
    client.post.return_value = response

    @asynccontextmanager
    async def connected():
        yield client

    provider.client = connected
    return client


def answer(probability):
    return {"id": "decision-test", "answers": [
        {"type": "predicate", "name": "mentions_name", "probability": probability},
    ], "usage": {"input_tokens": 100}}


async def test_probability_and_usage_with_spelling_variation(service):
    session = service.sessions.create()
    provider = service.ai.provider
    client = fake_client(provider, answer(.87))
    result = await provider.name_probability(session.id, 'ないとうさん、お願いします。', ['内藤', 'Naito'])
    assert result == {"probability": .87}
    args = client.post.call_args
    assert args.args == ('/decisions',)
    assert args.kwargs['body']['model'] == 'gpt-6-luna'
    assert 'ないとう' in args.kwargs['body']['input']
    assert '近い音' in args.kwargs['body']['questions'][0]['instructions']
    record = service.usage.list()[0]
    assert record['status'] == 'completed'
    assert record['inputTokens'] == 100
    assert estimate_usd(record, create_pricing_snapshot()) == pytest.approx(.00001)


@pytest.mark.parametrize('probability', [-.1, 1.1, True, '0.9', None, float('nan')])
async def test_invalid_probability_does_not_become_zero(service, probability):
    fake_client(service.ai.provider, answer(probability))
    with pytest.raises(AppError):
        await service.ai.provider.name_probability(service.sessions.create().id, '本文', ['内藤'])


async def test_refusal_and_empty_names(service):
    provider = service.ai.provider
    client = fake_client(provider, {"answers": [{"type": "refusal", "name": "mentions_name"}]})
    session = service.sessions.create()
    assert await provider.name_probability(session.id, '本文', []) == {"probability": None}
    client.post.assert_not_awaited()
    with pytest.raises(AppError):
        await provider.name_probability(session.id, '本文', ['内藤'])


async def test_endpoint_requires_active_session_and_valid_profile(service):
    session = service.sessions.create()
    request = {"id": "test", "path": f"/api/sessions/{session.id}/name-probability", "method": "POST",
               "body": compact({"text": "内藤さん", "profile": {"name": "内藤"}})}
    assert (await service.dispatch(request)).status != 200
    session.status = 'active'
    service.sessions.save(session)
    service.ai.provider.name_probability = AsyncMock(return_value={"probability": .9})
    result = await service.dispatch(request)
    assert result.value == {"probability": .9}
    service.ai.provider.name_probability.assert_awaited_once_with(session.id, '内藤さん', ['内藤'])
