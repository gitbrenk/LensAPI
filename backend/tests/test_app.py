import asyncio
from pathlib import Path

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app import app, create_app, get_lens_client
from backend.config import Settings


def request(test_app: FastAPI, method: str, path: str) -> httpx.Response:
    async def send() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=test_app),
            base_url="http://test",
        ) as client:
            return await client.request(method, path)

    return asyncio.run(send())


def test_health_endpoint_returns_ok() -> None:
    response = request(app, "GET", "/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_root_serves_static_frontend() -> None:
    response = request(app, "GET", "/")

    assert response.status_code == 200
    assert "Poly Lens Management" in response.text


def test_app_prefers_exported_frontend_when_available(
    tmp_path: Path,
    monkeypatch,
) -> None:
    frontend_out = tmp_path / "frontend-out"
    frontend_out.mkdir()
    (frontend_out / "index.html").write_text("<h1>Exported dashboard</h1>")
    static_dir = tmp_path / "package-static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<h1>Placeholder page</h1>")
    monkeypatch.setattr("backend.app.FRONTEND_OUT", frontend_out)
    monkeypatch.setattr("backend.app.STATIC_DIR", static_dir)

    test_app = create_app()
    response = request(test_app, "GET", "/")

    assert response.status_code == 200
    assert "Exported dashboard" in response.text
    assert "Placeholder page" not in response.text


def test_config_reports_availability_without_exposing_values(tmp_path: Path) -> None:
    app = create_app(
        static_dir=tmp_path,
        settings=Settings(
            lens_client_id="client-id",
            lens_client_secret="client-secret",
            lens_tenant_id="tenant-id",
            openrouter_api_key="openrouter-key",
        ),
    )

    response = request(app, "GET", "/api/config")

    assert response.status_code == 200
    assert response.json() == {
        "lensConfigured": True,
        "tenantConfigured": True,
        "openRouterConfigured": True,
    }
    assert "client-secret" not in response.text
    assert "openrouter-key" not in response.text


def test_connect_validates_configured_tenant(tmp_path: Path) -> None:
    app = create_app(
        static_dir=tmp_path,
        settings=Settings(
            lens_client_id="client-id",
            lens_client_secret="client-secret",
            lens_tenant_id="tenant-id",
        ),
    )

    class StubLensClient:
        async def get_tenant(self, tenant_id: str) -> dict[str, object]:
            assert tenant_id == "tenant-id"
            return {"id": tenant_id, "name": "Demo", "region": {"id": "US-1"}}

    app.dependency_overrides[get_lens_client] = lambda: StubLensClient()
    try:
        response = request(app, "POST", "/api/connect")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json() == {
        "connected": True,
        "tenant": {"id": "tenant-id", "name": "Demo", "region": {"id": "US-1"}},
    }


def test_connect_reports_missing_configuration(tmp_path: Path) -> None:
    app = create_app(static_dir=tmp_path, settings=Settings(_env_file=None))

    response = request(app, "POST", "/api/connect")

    assert response.status_code == 503
    assert "LENS_CLIENT_ID" in response.json()["detail"]


def test_inventory_rejects_page_sizes_above_lens_limit(tmp_path: Path) -> None:
    app = create_app(
        static_dir=tmp_path,
        settings=Settings(
            lens_client_id="client-id",
            lens_client_secret="client-secret",
            lens_tenant_id="tenant-id",
        ),
    )

    response = request(app, "GET", "/api/inventory?page_size=5001")

    assert response.status_code == 422


def test_insights_route_uses_configured_tenant_and_query_values(tmp_path: Path) -> None:
    app = create_app(
        static_dir=tmp_path,
        settings=Settings(
            lens_client_id="client-id",
            lens_client_secret="client-secret",
            lens_tenant_id="tenant-id",
        ),
    )

    class StubLensClient:
        async def get_insights(
            self,
            tenant_id: str,
            target_id: str,
            location_scope: str,
            time_scope: str,
            time_start: str,
            topic: str,
        ) -> dict[str, object]:
            assert tenant_id == "tenant-id"
            assert target_id == "device-id"
            assert location_scope == "DEVICE"
            assert time_scope == "WEEK"
            assert time_start == "2025-01-19T00:00:00.000Z"
            assert topic == "Call Usage"
            return {"series": [], "meta": {"topic": topic}}

    app.dependency_overrides[get_lens_client] = lambda: StubLensClient()
    try:
        response = request(
            app,
            "GET",
            "/api/insights?target_id=device-id&location_scope=DEVICE"
            "&time_scope=WEEK&time_start=2025-01-19T00%3A00%3A00.000Z&topic=Call+Usage",
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json() == {"series": [], "meta": {"topic": "Call Usage"}}


def test_device_monitoring_requires_a_selected_device(tmp_path: Path) -> None:
    app = create_app(static_dir=tmp_path)

    with TestClient(app) as client:
        with client.websocket_connect("/api/monitoring/device-status") as websocket:
            assert websocket.receive_json() == {
                "type": "error",
                "message": "Select at least one device to monitor.",
            }


def test_people_count_monitoring_uses_tenant_and_unique_rooms(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_app(
        static_dir=tmp_path,
        settings=Settings(
            lens_client_id="client-id",
            lens_client_secret="client-secret",
            lens_tenant_id="tenant-id",
        ),
    )
    subscription: dict[str, object] = {}

    async def capture_subscription(
        websocket,
        query: str,
        variables: dict[str, object],
    ) -> None:
        subscription["query"] = query
        subscription["variables"] = variables

    monkeypatch.setattr("backend.app.run_subscription", capture_subscription)

    with TestClient(app) as client:
        with client.websocket_connect(
            "/api/monitoring/people-count?room_ids=room-1%2Croom-2%2Croom-1"
        ):
            pass

    assert "peopleCountStream" in subscription["query"]
    assert subscription["variables"] == {
        "tenantId": "tenant-id",
        "roomIds": ["room-1", "room-2"],
    }
