import asyncio
import json

from fastapi import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, WebSocketException

from backend.lens import LensAPIError


SUBSCRIPTIONS_URL = "wss://api.silica-prod01.io.lens.poly.com/graphql"
DEVICE_STATUS_SUBSCRIPTION = """
subscription DeviceStream($deviceIds: [String!]!) {
  deviceStream(deviceIds: $deviceIds) {
    connected
    id
    name
    softwareVersion
    softwareBuild
  }
}
"""
PEOPLE_COUNT_SUBSCRIPTION = """
subscription PeopleCountStream($tenantId: ID!, $roomIds: [ID!]!) {
  peopleCountStream(tenantId: $tenantId, roomIds: $roomIds) {
    count
    updatedAt
    roomId
    tenantId
  }
}
"""


async def relay_subscription(
    browser: WebSocket,
    access_token: str,
    query: str,
    variables: dict[str, object],
) -> None:
    try:
        async with connect(
            SUBSCRIPTIONS_URL,
            subprotocols=["graphql-transport-ws", "graphql-ws"],
            additional_headers={"authorization": f"Bearer {access_token}"},
            open_timeout=10,
        ) as upstream:
            protocol = upstream.subprotocol
            if protocol not in {"graphql-transport-ws", "graphql-ws"}:
                raise LensAPIError("The Lens subscription protocol was not negotiated.")

            await upstream.send(json.dumps({"type": "connection_init"}))
            await _wait_for_ack(upstream)
            operation_type = "subscribe" if protocol == "graphql-transport-ws" else "start"
            await upstream.send(
                json.dumps(
                    {
                        "id": "1",
                        "type": operation_type,
                        "payload": {"query": query, "variables": variables},
                    }
                )
            )

            upstream_task = asyncio.create_task(_forward_updates(upstream, browser))
            browser_task = asyncio.create_task(_wait_for_browser_stop(browser))
            done, pending = await asyncio.wait(
                {upstream_task, browser_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in pending:
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            for task in done:
                try:
                    task.result()
                except WebSocketDisconnect:
                    pass

            stop_type = "complete" if protocol == "graphql-transport-ws" else "stop"
            await upstream.send(json.dumps({"id": "1", "type": stop_type}))
    except WebSocketDisconnect:
        return
    except (LensAPIError, ConnectionClosed, WebSocketException, OSError, TimeoutError) as exc:
        await _send_error(browser, str(exc) if isinstance(exc, LensAPIError) else "Lens subscription disconnected.")
    except json.JSONDecodeError:
        await _send_error(browser, "Lens subscription returned invalid JSON.")


async def _wait_for_ack(upstream: ClientConnection) -> None:
    try:
        while True:
            frame = json.loads(await asyncio.wait_for(upstream.recv(), timeout=10))
            if not isinstance(frame, dict):
                raise LensAPIError("Lens subscription returned an invalid handshake.")
            if frame.get("type") == "connection_ack":
                return
            if frame.get("type") == "error":
                raise LensAPIError("Lens rejected the subscription connection.")
    except TimeoutError as exc:
        raise LensAPIError("Lens subscription handshake timed out.") from exc


async def _forward_updates(upstream: ClientConnection, browser: WebSocket) -> None:
    async for raw_frame in upstream:
        frame = json.loads(raw_frame)
        if not isinstance(frame, dict):
            raise LensAPIError("Lens subscription returned an invalid message.")
        if frame.get("type") == "error":
            await _send_error(browser, _error_message(frame.get("payload")))
            return
        if frame.get("type") in {"next", "data"}:
            await browser.send_json(frame.get("payload", {}))
        if frame.get("type") in {"complete", "stop"}:
            return


async def _wait_for_browser_stop(browser: WebSocket) -> None:
    while await browser.receive_text() != "stop":
        continue


async def _send_error(browser: WebSocket, message: str) -> None:
    await browser.send_json({"type": "error", "message": message})


def _error_message(payload: object) -> str:
    if isinstance(payload, str):
        return payload
    if isinstance(payload, list):
        messages = [
            item["message"]
            for item in payload
            if isinstance(item, dict) and isinstance(item.get("message"), str)
        ]
        if messages:
            return "; ".join(messages)
    return "Lens rejected the subscription."
