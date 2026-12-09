import asyncio
import json

from backend import subscriptions


class FakeUpstream:
    subprotocol = "graphql-transport-ws"

    def __init__(self) -> None:
        self.sent: list[dict[str, object]] = []
        self.frames = [
            json.dumps(
                {
                    "id": "1",
                    "type": "next",
                    "payload": {
                        "data": {
                            "deviceStream": {
                                "id": "device-1",
                                "connected": False,
                            }
                        }
                    },
                }
            ),
            json.dumps({"id": "1", "type": "complete"}),
        ]

    async def send(self, raw_frame: str) -> None:
        self.sent.append(json.loads(raw_frame))

    async def recv(self) -> str:
        return json.dumps({"type": "connection_ack"})

    def __aiter__(self) -> "FakeUpstream":
        return self

    async def __anext__(self) -> str:
        if not self.frames:
            raise StopAsyncIteration
        return self.frames.pop(0)


class FakeBrowser:
    def __init__(self) -> None:
        self.messages: list[dict[str, object]] = []

    async def send_json(self, message: dict[str, object]) -> None:
        self.messages.append(message)

    async def receive_text(self) -> str:
        return "stop"


class FakeConnectionContext:
    def __init__(self, upstream: FakeUpstream) -> None:
        self.upstream = upstream

    async def __aenter__(self) -> FakeUpstream:
        return self.upstream

    async def __aexit__(self, *_: object) -> None:
        return None


def test_relay_authenticates_starts_and_forwards_subscription(monkeypatch) -> None:
    upstream = FakeUpstream()
    browser = FakeBrowser()
    connection_arguments: dict[str, object] = {}

    def fake_connect(*args: object, **kwargs: object) -> FakeConnectionContext:
        connection_arguments["url"] = args[0]
        connection_arguments.update(kwargs)
        return FakeConnectionContext(upstream)

    monkeypatch.setattr(subscriptions, "connect", fake_connect)

    asyncio.run(
        subscriptions.relay_subscription(
            browser,
            "access-token",
            "subscription DeviceStream { deviceStream { id connected } }",
            {"deviceIds": ["device-1"]},
        )
    )

    assert connection_arguments["additional_headers"] == {
        "authorization": "Bearer access-token"
    }
    assert upstream.sent == [
        {"type": "connection_init"},
        {
            "id": "1",
            "type": "subscribe",
            "payload": {
                "query": "subscription DeviceStream { deviceStream { id connected } }",
                "variables": {"deviceIds": ["device-1"]},
            },
        },
        {"id": "1", "type": "complete"},
    ]
    assert browser.messages == [
        {"data": {"deviceStream": {"id": "device-1", "connected": False}}}
    ]
