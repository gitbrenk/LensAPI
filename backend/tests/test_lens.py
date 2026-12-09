import asyncio
import json

import httpx
import pytest

from backend.config import Settings
from backend.lens import AUTH_URL, GRAPHQL_URL, LensAPIError, LensClient


def make_settings() -> Settings:
    return Settings(
        lens_client_id="client-id",
        lens_client_secret="client-secret",
        lens_tenant_id="tenant-id",
    )


def test_oauth_token_is_cached_and_refreshed_before_expiry(monkeypatch) -> None:
    clock = [0.0]
    monkeypatch.setattr("backend.lens.time.monotonic", lambda: clock[0])
    auth_requests = 0

    def handle_request(request: httpx.Request) -> httpx.Response:
        nonlocal auth_requests
        if request.url == httpx.URL(AUTH_URL):
            auth_requests += 1
            assert json.loads(request.content) == {
                "client_id": "client-id",
                "client_secret": "client-secret",
                "grant_type": "client_credentials",
            }
            return httpx.Response(
                200,
                json={"access_token": f"token-{auth_requests}", "expires_in": 120},
            )

        assert request.url == httpx.URL(GRAPHQL_URL)
        assert request.headers["authorization"].startswith("Bearer token-")
        return httpx.Response(200, json={"data": {"ok": True}})

    async def exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            client = LensClient(make_settings(), http)
            await client.graphql("query { ok }")
            await client.graphql("query { ok }")
            clock[0] = 109
            await client.graphql("query { ok }")

    asyncio.run(exercise())

    assert auth_requests == 2


def test_graphql_errors_are_reported_for_http_200() -> None:
    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        return httpx.Response(
            200,
            json={"errors": [{"message": "Query is not authorized"}]},
        )

    async def exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            client = LensClient(make_settings(), http)
            with pytest.raises(LensAPIError, match="Query is not authorized"):
                await client.graphql("query { privateField }")

    asyncio.run(exercise())


def test_tenant_query_requires_region_context() -> None:
    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        return httpx.Response(
            200,
            json={"data": {"tenant": {"id": "tenant-id", "name": "Demo"}}},
        )

    async def exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            client = LensClient(make_settings(), http)
            with pytest.raises(LensAPIError, match="did not include its region"):
                await client.get_tenant("tenant-id")

    asyncio.run(exercise())


def test_inventory_query_uses_tenant_region_and_pagination() -> None:
    captured: dict[str, object] = {}

    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "data": {
                    "tenant": {
                        "id": "tenant-id",
                        "name": "Demo",
                        "region": {"id": "EU-1"},
                        "inventory": {
                            "deviceSearch": {
                                "edges": [
                                    {
                                        "node": {
                                            "id": "device-1",
                                            "name": "Studio",
                                            "connected": True,
                                            "hardwareModel": "Studio X50",
                                            "softwareVersion": "1.2.3",
                                            "site": None,
                                            "room": None,
                                        }
                                    }
                                ],
                                "pageInfo": {
                                    "totalCount": 11,
                                    "countOnPage": 1,
                                    "nextToken": "next-page",
                                    "hasNextPage": True,
                                },
                            }
                        },
                    }
                }
            },
        )

    async def exercise() -> dict[str, object]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            client = LensClient(make_settings(), http)
            return await client.search_devices(
                tenant_id="tenant-id",
                page_size=50,
                next_token="page-token",
                search="Studio",
                sort_field="name",
                sort_direction="DESC",
            )

    result = asyncio.run(exercise())
    request_body = captured["body"]

    assert isinstance(request_body, dict)
    assert request_body["variables"] == {
        "tenantId": "tenant-id",
        "params": {
            "pageSize": 50,
            "nextToken": "page-token",
            "sort": {"fields": [{"direction": "DESC", "name": "name"}]},
            "filter": {"contains": "Studio", "field": "name"},
        },
    }
    assert "region" in request_body["query"]
    assert result["tenant"] == {
        "id": "tenant-id",
        "name": "Demo",
        "region": {"id": "EU-1"},
    }
    assert result["devices"][0]["id"] == "device-1"
    assert result["pageInfo"]["nextToken"] == "next-page"


def test_reboot_mutation_is_scoped_to_selected_device() -> None:
    captured: dict[str, object] = {}

    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"data": {"rebootDevice": {"success": True, "error": None}}},
        )

    async def exercise() -> dict[str, object]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            return await LensClient(make_settings(), http).reboot_device(
                "device-id",
                include_linked_devices=True,
            )

    result = asyncio.run(exercise())
    request_body = captured["body"]

    assert isinstance(request_body, dict)
    assert "rebootDevice" in request_body["query"]
    assert request_body["variables"] == {
        "deviceId": "device-id",
        "includeLinkedDevices": True,
    }
    assert result["success"] is True


def test_device_name_update_sends_only_name_field() -> None:
    captured: dict[str, object] = {}

    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"data": {"updateDevice": {"name": "New device name"}}},
        )

    async def exercise() -> dict[str, object]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            return await LensClient(make_settings(), http).update_device_name(
                "device-id",
                "New device name",
            )

    result = asyncio.run(exercise())
    request_body = captured["body"]

    assert isinstance(request_body, dict)
    assert request_body["variables"] == {
        "deviceId": "device-id",
        "fields": {"name": "New device name"},
    }
    assert result == {"name": "New device name"}


def test_device_software_update_reports_mutation_failure() -> None:
    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        return httpx.Response(
            200,
            json={
                "data": {
                    "updateDeviceOS": {
                        "success": False,
                        "error": "Device is offline",
                    }
                }
            },
        )

    async def exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            with pytest.raises(LensAPIError, match="Device is offline"):
                await LensClient(make_settings(), http).update_device_os("device-id")

    asyncio.run(exercise())


def test_platform_tenant_list_and_create_use_documented_operations() -> None:
    captured: list[dict[str, object]] = []

    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        body = json.loads(request.content)
        captured.append(body)
        if "AccessibleTenants" in body["query"]:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "tenants": [
                            {
                                "id": "tenant-id",
                                "name": "Demo",
                                "region": {"id": "US-1"},
                                "memberCount": 2,
                                "deviceCount": 15,
                                "roomData": {"total": 3},
                            }
                        ]
                    }
                },
            )
        return httpx.Response(
            200,
            json={"data": {"createTenant": {"id": "new-tenant", "name": "New Tenant"}}},
        )

    async def exercise() -> tuple[list[dict[str, object]], dict[str, object]]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            client = LensClient(make_settings(), http)
            tenants = await client.get_tenants()
            tenant = await client.create_tenant("New Tenant")
            return tenants, tenant

    tenants, created = asyncio.run(exercise())

    assert tenants[0]["deviceCount"] == 15
    assert created == {"id": "new-tenant", "name": "New Tenant"}
    assert captured[1]["variables"] == {"name": "New Tenant"}
    assert "createTenant" in captured[1]["query"]


def test_insights_query_sends_aligned_chart_variables() -> None:
    captured: dict[str, object] = {}

    def handle_request(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL(AUTH_URL):
            return httpx.Response(
                200,
                json={"access_token": "token", "expires_in": 86400},
            )
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "data": {
                    "charts": {
                        "series": [],
                        "meta": {"topic": "Call Usage", "timeScope": "WEEK"},
                    }
                }
            },
        )

    async def exercise() -> dict[str, object]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as http:
            return await LensClient(make_settings(), http).get_insights(
                tenant_id="tenant-id",
                target_id="device-id",
                location_scope="DEVICE",
                time_scope="WEEK",
                time_start="2025-01-19T00:00:00.000Z",
                topic="Call Usage",
            )

    result = asyncio.run(exercise())
    request_body = captured["body"]

    assert isinstance(request_body, dict)
    assert request_body["variables"] == {
        "tenantId": ["tenant-id"],
        "chartsId": "device-id",
        "locationScope": "DEVICE",
        "timeScope": "WEEK",
        "timeStart": "2025-01-19T00:00:00.000Z",
        "topic": "Call Usage",
    }
    assert "charts(" in request_body["query"]
    assert result["meta"] == {"topic": "Call Usage", "timeScope": "WEEK"}
