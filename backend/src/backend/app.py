from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, AsyncIterator, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import Settings
from backend.lens import LensAPIError, LensClient
from backend.subscriptions import (
    DEVICE_STATUS_SUBSCRIPTION,
    PEOPLE_COUNT_SUBSCRIPTION,
    relay_subscription,
)

PROJECT_ROOT = Path(__file__).resolve().parents[3]
FRONTEND_OUT = PROJECT_ROOT / "frontend" / "out"
STATIC_DIR = Path(__file__).parent / "static"


class DeviceActionRequest(BaseModel):
    device_id: str = Field(min_length=1)
    include_linked_devices: bool = False


class DeviceNameRequest(BaseModel):
    device_id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=128)


class TenantCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_lens_client(request: Request) -> LensClient:
    return lens_client_for_app(request.app)


def lens_client_for_app(app: FastAPI) -> LensClient:
    settings = app.state.settings
    if not settings.ready:
        raise HTTPException(
            status_code=503,
            detail=(
                "Set LENS_CLIENT_ID, LENS_CLIENT_SECRET, and LENS_TENANT_ID "
                "in the project .env file."
            ),
        )
    if app.state.lens_client is None:
        app.state.lens_client = LensClient(settings)
    return app.state.lens_client


def create_app(
    static_dir: Path | None = None,
    settings: Settings | None = None,
) -> FastAPI:
    if static_dir is None:
        static_dir = FRONTEND_OUT if FRONTEND_OUT.is_dir() else STATIC_DIR

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        yield
        client = app.state.lens_client
        if client is not None:
            await client.close()

    app = FastAPI(title="Poly Lens Management API", lifespan=lifespan)
    app.state.settings = settings or Settings()
    app.state.lens_client = None

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/config")
    def configuration(current_settings: Settings = Depends(get_settings)) -> dict[str, bool]:
        return {
            "lensConfigured": current_settings.lens_configured,
            "tenantConfigured": current_settings.tenant_configured,
            "openRouterConfigured": bool(
                current_settings.openrouter_api_key.get_secret_value().strip()
            ),
        }

    @app.post("/api/connect")
    async def connect(
        current_settings: Settings = Depends(get_settings),
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        tenant = await lens_client.get_tenant(current_settings.lens_tenant_id)
        return {"connected": True, "tenant": tenant}

    @app.get("/api/inventory")
    async def inventory(
        page_size: Annotated[int, Query(ge=1, le=5000)] = 25,
        next_token: str | None = None,
        search: str | None = None,
        sort_field: Literal["id", "name", "hardwareModel", "softwareVersion"] = "name",
        sort_direction: Literal["ASC", "DESC"] = "ASC",
        current_settings: Settings = Depends(get_settings),
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.search_devices(
            tenant_id=current_settings.lens_tenant_id,
            page_size=page_size,
            next_token=next_token,
            search=search,
            sort_field=sort_field,
            sort_direction=sort_direction,
        )

    @app.post("/api/device-controls/reboot")
    async def reboot_device(
        action: DeviceActionRequest,
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.reboot_device(
            action.device_id,
            action.include_linked_devices,
        )

    @app.patch("/api/device-controls/device-name")
    async def update_device_name(
        update: DeviceNameRequest,
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.update_device_name(update.device_id, update.name)

    @app.post("/api/device-software/update")
    async def update_device_os(
        action: DeviceActionRequest,
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.update_device_os(action.device_id)

    @app.get("/api/platform/tenants")
    async def tenants(
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return {"tenants": await lens_client.get_tenants()}

    @app.post("/api/platform/tenants")
    async def create_tenant(
        tenant: TenantCreateRequest,
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.create_tenant(tenant.name)

    @app.get("/api/insights")
    async def insights(
        target_id: str,
        location_scope: Literal["DEVICE", "ROOM"],
        time_scope: Literal["DAY", "WEEK", "MONTH", "QUARTER", "YEAR"],
        time_start: str,
        topic: str,
        current_settings: Settings = Depends(get_settings),
        lens_client: LensClient = Depends(get_lens_client),
    ) -> dict[str, object]:
        return await lens_client.get_insights(
            tenant_id=current_settings.lens_tenant_id,
            target_id=target_id,
            location_scope=location_scope,
            time_scope=time_scope,
            time_start=time_start,
            topic=topic,
        )

    @app.websocket("/api/monitoring/device-status")
    async def device_status(websocket: WebSocket) -> None:
        await websocket.accept()
        device_ids = list(
            dict.fromkeys(
                item.strip()
                for item in websocket.query_params.get("device_ids", "").split(",")
                if item.strip()
            )
        )
        if not device_ids:
            await websocket.send_json(
                {"type": "error", "message": "Select at least one device to monitor."}
            )
            await websocket.close(code=1008)
            return
        await run_subscription(
            websocket,
            DEVICE_STATUS_SUBSCRIPTION,
            {"deviceIds": device_ids},
        )

    @app.websocket("/api/monitoring/people-count")
    async def people_count(websocket: WebSocket) -> None:
        await websocket.accept()
        settings = websocket.app.state.settings
        room_ids = list(
            dict.fromkeys(
                item.strip()
                for item in websocket.query_params.get("room_ids", "").split(",")
                if item.strip()
            )
        )
        if not settings.ready:
            await websocket.send_json(
                {
                    "type": "error",
                    "message": "Configure Lens credentials and tenant ID before monitoring.",
                }
            )
            await websocket.close(code=1008)
            return
        if not room_ids:
            await websocket.send_json(
                {"type": "error", "message": "Select a device with an assigned room."}
            )
            await websocket.close(code=1008)
            return
        await run_subscription(
            websocket,
            PEOPLE_COUNT_SUBSCRIPTION,
            {"tenantId": settings.lens_tenant_id, "roomIds": room_ids},
        )

    @app.exception_handler(LensAPIError)
    async def handle_lens_error(
        request: Request,
        error: LensAPIError,
    ) -> JSONResponse:
        return JSONResponse(status_code=502, content={"detail": str(error)})

    app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")
    return app


async def run_subscription(
    websocket: WebSocket,
    query: str,
    variables: dict[str, object],
) -> None:
    try:
        client = lens_client_for_app(websocket.app)
        token = await client.access_token()
        await relay_subscription(websocket, token, query, variables)
    except HTTPException as error:
        await websocket.send_json({"type": "error", "message": error.detail})
        await websocket.close(code=1008)
    except LensAPIError as error:
        await websocket.send_json({"type": "error", "message": str(error)})
        await websocket.close(code=1011)


app = create_app()
