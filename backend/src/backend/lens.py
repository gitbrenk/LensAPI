import time
from typing import Any

import httpx

from backend.config import Settings


AUTH_URL = "https://login.lens.poly.com/oauth/token"
GRAPHQL_URL = "https://api.silica-prod01.io.lens.poly.com/graphql"
TENANT_QUERY = """
query GetConfiguredTenant($tenantId: ID!) {
  tenant(id: $tenantId) {
    id
    name
    region {
      id
    }
  }
}
"""
INVENTORY_QUERY = """
query SearchDevices($tenantId: ID!, $params: DeviceFindArgs) {
  tenant(id: $tenantId) {
    id
    name
    region {
      id
    }
    inventory {
      deviceSearch(params: $params) {
        edges {
          node {
            id
            name
            connected
            hardwareModel
            productId
            softwareVersion
            softwareBuild
            site {
              id
              name
            }
            room {
              id
              name
            }
          }
        }
        pageInfo {
          totalCount
          countOnPage
          nextToken
          hasNextPage
        }
      }
    }
  }
}
"""
TENANTS_QUERY = """
query AccessibleTenants {
  tenants {
    id
    name
    region {
      id
    }
    memberCount
    deviceCount
    roomData {
      total
    }
  }
}
"""
REBOOT_DEVICE_MUTATION = """
mutation RebootDevice($deviceId: String!, $includeLinkedDevices: Boolean!) {
  rebootDevice(deviceId: $deviceId, includeLinkedDevices: $includeLinkedDevices) {
    error
    success
  }
}
"""
UPDATE_DEVICE_MUTATION = """
mutation UpdateDeviceName($deviceId: String!, $fields: UpdateDeviceRequest!) {
  updateDevice(fields: $fields, id: $deviceId) {
    name
  }
}
"""
UPDATE_DEVICE_OS_MUTATION = """
mutation UpdateDeviceOS($deviceId: String!) {
  updateDeviceOS(deviceId: $deviceId) {
    error
    success
  }
}
"""
CREATE_TENANT_MUTATION = """
mutation CreateTenant($name: String!) {
  createTenant(name: $name) {
    id
    name
  }
}
"""
INSIGHTS_QUERY = """
query DeviceRoomInsights(
  $tenantId: [String!]!
  $chartsId: ID!
  $locationScope: LocationScope!
  $timeScope: TimeScope!
  $timeStart: Date!
  $topic: ID!
) {
  charts(
    tenantId: $tenantId
    id: $chartsId
    locationScope: $locationScope
    timeScope: $timeScope
    timeStart: $timeStart
    topic: $topic
  ) {
    invocationId
    series {
      name
      data {
        count
        total
        x
        y
        z
      }
    }
    meta {
      ... on InsightChartMeta {
        topic
        aggType
        timeScope
        increment
        childCount
        otherCount
      }
    }
  }
}
"""


class LensAPIError(Exception):
    pass


class LensClient:
    def __init__(
        self,
        settings: Settings,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings
        self._http = http_client or httpx.AsyncClient(timeout=15, http2=True)
        self._owns_http_client = http_client is None
        self._access_token: str | None = None
        self._token_expires_at = 0.0
        self._token_refresh_margin = 60.0

    async def close(self) -> None:
        if self._owns_http_client:
            await self._http.aclose()

    async def access_token(self) -> str:
        return await self._get_access_token()

    async def get_tenant(self, tenant_id: str) -> dict[str, Any]:
        data = await self.graphql(TENANT_QUERY, {"tenantId": tenant_id})
        tenant = data.get("tenant")
        if not isinstance(tenant, dict) or tenant.get("id") != tenant_id:
            raise LensAPIError("The configured Lens tenant was not found or accessible.")

        region = tenant.get("region")
        if not isinstance(region, dict) or not region.get("id"):
            raise LensAPIError("The Lens tenant response did not include its region.")
        return tenant

    async def search_devices(
        self,
        tenant_id: str,
        page_size: int,
        next_token: str | None,
        search: str | None,
        sort_field: str,
        sort_direction: str,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {
            "pageSize": page_size,
            "nextToken": next_token,
            "sort": {
                "fields": [{"direction": sort_direction, "name": sort_field}],
            },
        }
        if search and search.strip():
            params["filter"] = {"contains": search.strip(), "field": "name"}

        data = await self.graphql(
            INVENTORY_QUERY,
            {"tenantId": tenant_id, "params": params},
        )
        tenant = data.get("tenant")
        if not isinstance(tenant, dict) or tenant.get("id") != tenant_id:
            raise LensAPIError("The configured Lens tenant was not found or accessible.")
        region = tenant.get("region")
        if not isinstance(region, dict) or not region.get("id"):
            raise LensAPIError("The Lens tenant response did not include its region.")

        inventory = tenant.get("inventory")
        result = inventory.get("deviceSearch") if isinstance(inventory, dict) else None
        if not isinstance(result, dict):
            raise LensAPIError("The Lens API returned no inventory search results.")

        edges = result.get("edges")
        page_info = result.get("pageInfo")
        if not isinstance(edges, list) or not isinstance(page_info, dict):
            raise LensAPIError("The Lens API returned invalid inventory search results.")

        devices: list[dict[str, Any]] = []
        for edge in edges:
            if not isinstance(edge, dict) or not isinstance(edge.get("node"), dict):
                raise LensAPIError("The Lens API returned an invalid inventory device.")
            devices.append(edge["node"])

        return {
            "tenant": {
                "id": tenant["id"],
                "name": tenant.get("name"),
                "region": region,
            },
            "devices": devices,
            "pageInfo": page_info,
        }

    async def reboot_device(
        self,
        device_id: str,
        include_linked_devices: bool = False,
    ) -> dict[str, Any]:
        data = await self.graphql(
            REBOOT_DEVICE_MUTATION,
            {
                "deviceId": device_id,
                "includeLinkedDevices": include_linked_devices,
            },
        )
        return self._require_success(data, "rebootDevice")

    async def update_device_name(self, device_id: str, name: str) -> dict[str, Any]:
        data = await self.graphql(
            UPDATE_DEVICE_MUTATION,
            {"deviceId": device_id, "fields": {"name": name}},
        )
        result = data.get("updateDevice")
        if not isinstance(result, dict):
            raise LensAPIError("The Lens API did not return the updated device.")
        return result

    async def update_device_os(self, device_id: str) -> dict[str, Any]:
        data = await self.graphql(
            UPDATE_DEVICE_OS_MUTATION,
            {"deviceId": device_id},
        )
        return self._require_success(data, "updateDeviceOS")

    async def get_tenants(self) -> list[dict[str, Any]]:
        data = await self.graphql(TENANTS_QUERY)
        tenants = data.get("tenants")
        if not isinstance(tenants, list) or not all(
            isinstance(tenant, dict) for tenant in tenants
        ):
            raise LensAPIError("The Lens API returned an invalid tenant list.")
        return tenants

    async def create_tenant(self, name: str) -> dict[str, Any]:
        data = await self.graphql(CREATE_TENANT_MUTATION, {"name": name})
        tenant = data.get("createTenant")
        if not isinstance(tenant, dict) or not tenant.get("id"):
            raise LensAPIError("The Lens API did not return the created tenant.")
        return tenant

    async def get_insights(
        self,
        tenant_id: str,
        target_id: str,
        location_scope: str,
        time_scope: str,
        time_start: str,
        topic: str,
    ) -> dict[str, Any]:
        data = await self.graphql(
            INSIGHTS_QUERY,
            {
                "tenantId": [tenant_id],
                "chartsId": target_id,
                "locationScope": location_scope,
                "timeScope": time_scope,
                "timeStart": time_start,
                "topic": topic,
            },
        )
        charts = data.get("charts")
        if not isinstance(charts, dict):
            raise LensAPIError("The Lens API returned no chart data.")
        return charts

    @staticmethod
    def _require_success(data: dict[str, Any], operation: str) -> dict[str, Any]:
        result = data.get(operation)
        if not isinstance(result, dict):
            raise LensAPIError(f"The Lens API returned no {operation} result.")
        if result.get("success") is not True:
            error = result.get("error")
            detail = error if isinstance(error, str) and error else f"{operation} failed."
            raise LensAPIError(detail)
        return result

    async def graphql(
        self,
        query: str,
        variables: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        token = await self._get_access_token()
        try:
            response = await self._http.post(
                GRAPHQL_URL,
                json={"query": query, "variables": variables or {}},
                headers={"authorization": f"Bearer {token}"},
            )
        except httpx.RequestError as exc:
            raise LensAPIError("Unable to reach the Lens GraphQL API.") from exc

        if response.is_error:
            raise LensAPIError(
                f"The Lens GraphQL API returned HTTP {response.status_code}."
            )

        payload = self._json_object(response, "Lens GraphQL API")
        errors = payload.get("errors")
        if errors:
            messages = [
                error["message"]
                for error in errors
                if isinstance(error, dict) and isinstance(error.get("message"), str)
            ]
            detail = "; ".join(messages) or "The GraphQL operation failed."
            raise LensAPIError(detail)

        data = payload.get("data")
        if not isinstance(data, dict):
            raise LensAPIError("The Lens GraphQL API returned no data.")
        return data

    async def _get_access_token(self) -> str:
        now = time.monotonic()
        if self._access_token and now < self._token_expires_at - self._token_refresh_margin:
            return self._access_token

        try:
            response = await self._http.post(
                AUTH_URL,
                json={
                    "client_id": self._settings.lens_client_id,
                    "client_secret": self._settings.lens_client_secret.get_secret_value(),
                    "grant_type": "client_credentials",
                },
            )
        except httpx.RequestError as exc:
            raise LensAPIError("Unable to reach the Lens authentication service.") from exc

        if response.is_error:
            raise LensAPIError(
                f"Lens authentication failed with HTTP {response.status_code}."
            )

        payload = self._json_object(response, "Lens authentication service")
        access_token = payload.get("access_token")
        expires_in = payload.get("expires_in")
        if not isinstance(access_token, str) or not access_token:
            raise LensAPIError("Lens authentication did not return an access token.")
        if not isinstance(expires_in, (int, float)) or expires_in <= 0:
            raise LensAPIError("Lens authentication returned an invalid token lifetime.")

        self._access_token = access_token
        self._token_expires_at = now + expires_in
        self._token_refresh_margin = min(60.0, expires_in / 10)
        return access_token

    @staticmethod
    def _json_object(response: httpx.Response, service: str) -> dict[str, Any]:
        try:
            payload = response.json()
        except ValueError as exc:
            raise LensAPIError(f"{service} returned invalid JSON.") from exc
        if not isinstance(payload, dict):
            raise LensAPIError(f"{service} returned an invalid response.")
        return payload
