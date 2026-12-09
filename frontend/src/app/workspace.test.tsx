import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Workspace, { getPeriodStart } from "./workspace";

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

const configuration = {
  lensConfigured: true,
  tenantConfigured: true,
  openRouterConfigured: true,
};

const connectedTenant = {
  id: "tenant-id",
  name: "Test Tenant",
  region: { id: "EU-1" },
};

function inventoryResponse(
  deviceName: string,
  nextToken: string | null,
  hasNextPage: boolean,
) {
  return {
    tenant: connectedTenant,
    devices: [
      {
        id: `id-${deviceName}`,
        name: deviceName,
        connected: true,
        hardwareModel: "Studio X50",
        productId: "pid-1",
        softwareVersion: "1.2.3",
        softwareBuild: "build-1",
        site: { id: "site-1", name: "London" },
        room: { id: "room-1", name: "Meeting room" },
      },
    ],
    pageInfo: {
      totalCount: 2,
      countOnPage: 1,
      nextToken,
      hasNextPage,
    },
  };
}

async function prepareConnectedWorkspace(fetchMock: ReturnType<typeof vi.fn>) {
  fetchMock
    .mockResolvedValueOnce(jsonResponse(configuration))
    .mockResolvedValueOnce(jsonResponse({ connected: true, tenant: connectedTenant }))
    .mockResolvedValueOnce(jsonResponse(inventoryResponse("Studio initial", null, false)));

  render(<Workspace />);
  fireEvent.click(await screen.findByRole("button", { name: "Test Lens connection" }));
  await screen.findByText("Studio initial");
}

describe("Lens workspace", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calculates UTC-aligned Lens insight period starts", () => {
    const now = new Date("2025-03-19T15:30:00.000Z");

    expect(getPeriodStart("DAY", now)).toBe("2025-03-19T00:00:00.000Z");
    expect(getPeriodStart("WEEK", now)).toBe("2025-03-16T00:00:00.000Z");
    expect(getPeriodStart("MONTH", now)).toBe("2025-03-01T00:00:00.000Z");
    expect(getPeriodStart("QUARTER", now)).toBe("2025-01-01T00:00:00.000Z");
    expect(getPeriodStart("YEAR", now)).toBe("2025-01-01T00:00:00.000Z");
  });

  it("reports missing environment configuration", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        lensConfigured: false,
        tenantConfigured: false,
        openRouterConfigured: false,
      }),
    );

    render(<Workspace />);

    expect(await screen.findByText(/Configure LENS_CLIENT_ID/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test Lens connection" })).not.toBeInTheDocument();
  });

  it("connects, searches inventory, and follows the pagination token", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(configuration))
      .mockResolvedValueOnce(jsonResponse({ connected: true, tenant: connectedTenant }))
      .mockResolvedValueOnce(jsonResponse(inventoryResponse("Studio initial", "initial-token", true)))
      .mockResolvedValueOnce(jsonResponse(inventoryResponse("Studio filtered", "search-token", true)))
      .mockResolvedValueOnce(jsonResponse(inventoryResponse("Studio next", null, false)));

    render(<Workspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Test Lens connection" }));

    expect(await screen.findByText("Test Tenant")).toBeInTheDocument();
    expect(await screen.findByText("Studio initial")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Inventory Reporting & Management" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Device name" }), {
      target: { value: "Studio filtered" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Studio filtered")).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchMock.mock.calls[3][0]).toContain("search=Studio+filtered");
    });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Studio next")).toBeInTheDocument();
    expect(fetchMock.mock.calls[4][0]).toContain("next_token=search-token");
  });

  it("shows online devices by default and expands to show offline devices", async () => {
    const inventory = inventoryResponse("Online device", null, false);
    inventory.devices.push({
      ...inventory.devices[0],
      id: "offline-device",
      name: "Offline device",
      connected: false,
    });
    fetchMock
      .mockResolvedValueOnce(jsonResponse(configuration))
      .mockResolvedValueOnce(jsonResponse({ connected: true, tenant: connectedTenant }))
      .mockResolvedValueOnce(jsonResponse(inventory));

    render(<Workspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Test Lens connection" }));

    expect(await screen.findByText("Online device")).toBeVisible();
    expect(screen.getByText("Offline device")).not.toBeVisible();

    fireEvent.click(screen.getByText("Show offline devices (1)"));

    expect(screen.getByText("Offline device")).toBeVisible();
  });

  it("requires confirmation before rebooting and submits a device rename", async () => {
    await prepareConnectedWorkspace(fetchMock);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ success: true, error: null }))
      .mockResolvedValueOnce(jsonResponse({ name: "Renamed device" }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await screen.findByText("Test Tenant");
    fireEvent.click(screen.getByRole("button", { name: "Device Controls" }));
    fireEvent.click(screen.getByRole("button", { name: "Reboot selected device" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls[3][0]).toBe("/api/device-controls/reboot");
    });
    expect(confirm).toHaveBeenCalledWith(
      "Reboot Studio initial? This ends active calls.",
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Device name" }), {
      target: { value: "Renamed device" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls[4][0]).toBe("/api/device-controls/device-name");
    });
    expect(JSON.parse(String(fetchMock.mock.calls[4][1]?.body))).toEqual({
      device_id: "id-Studio initial",
      name: "Renamed device",
    });
    expect(await screen.findByText("Device name updated to Renamed device.")).toBeInTheDocument();
  });

  it("confirms a software update request for the selected device", async () => {
    await prepareConnectedWorkspace(fetchMock);
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, error: null }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await screen.findByText("Test Tenant");
    fireEvent.click(screen.getByRole("button", { name: "Device Software" }));
    expect(await screen.findByText("build-1")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Request operating system update" }),
    );

    await waitFor(() => {
      expect(fetchMock.mock.calls[3][0]).toBe("/api/device-software/update");
    });
    expect(confirm).toHaveBeenCalledWith(
      "Request an operating system update for Studio initial?",
    );
    expect(JSON.parse(String(fetchMock.mock.calls[3][1]?.body))).toEqual({
      device_id: "id-Studio initial",
    });
  });

  it("loads accessible tenants and confirms tenant creation", async () => {
    await prepareConnectedWorkspace(fetchMock);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          tenants: [
            {
              id: "tenant-id",
              name: "Test Tenant",
              region: { id: "EU-1" },
              memberCount: 2,
              deviceCount: 15,
              roomData: { total: 3 },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: "new-tenant", name: "New tenant" }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await screen.findByText("Test Tenant");
    fireEvent.click(screen.getByRole("button", { name: "Platform Management" }));
    expect(await screen.findByText("15")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "New tenant name" }), {
      target: { value: "New tenant" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tenant" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls[4][0]).toBe("/api/platform/tenants");
    });
    expect(confirm).toHaveBeenCalledWith("Create the Lens tenant “New tenant”?");
    expect(JSON.parse(String(fetchMock.mock.calls[4][1]?.body))).toEqual({
      name: "New tenant",
    });
  });

  it("loads device insights using the selected scope, topic, and aligned period", async () => {
    await prepareConnectedWorkspace(fetchMock);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        series: [
          {
            name: "Studio initial",
            data: [
              {
                count: 18,
                total: null,
                x: "2025-03-16T00:00:00.000Z",
                y: 18,
                z: null,
              },
            ],
          },
        ],
        meta: {
          topic: "Call Usage",
          aggType: "COUNT",
          timeScope: "WEEK",
          increment: "DAY",
          childCount: 0,
          otherCount: 0,
        },
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Device & Room Insights" }));
    fireEvent.click(screen.getByRole("button", { name: "Load insights" }));

    expect(await screen.findByRole("heading", { name: "Studio initial" })).toBeInTheDocument();
    const [url] = fetchMock.mock.calls[3];
    expect(url).toContain("/api/insights?");
    const params = new URL(String(url), "http://localhost").searchParams;
    expect(params.get("target_id")).toBe("id-Studio initial");
    expect(params.get("location_scope")).toBe("DEVICE");
    expect(params.get("topic")).toBe("Call Usage");
    expect(params.get("time_scope")).toBe("WEEK");
    expect(params.get("time_start")).toBe(getPeriodStart("WEEK"));
  });

  it("starts and stops a device status stream for selected devices", async () => {
    await prepareConnectedWorkspace(fetchMock);
    const sockets: Array<{
      url: string;
      onclose: (() => void) | null;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    vi.stubGlobal(
      "WebSocket",
      function MockWebSocket(url: string) {
        const socket: {
          url: string;
          onopen: (() => void) | null;
          onmessage: ((event: MessageEvent) => void) | null;
          onerror: (() => void) | null;
          onclose: (() => void) | null;
          close: ReturnType<typeof vi.fn>;
        } = {
          url,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          close: vi.fn(() => socket.onclose?.()),
        };
        sockets.push(socket);
        return socket;
      },
    );

    fireEvent.click(await screen.findByRole("button", { name: "Near Real-Time Monitoring" }));
    fireEvent.click(screen.getByRole("button", { name: "Start device stream" }));
    expect(sockets[0].url).toContain("/api/monitoring/device-status?device_ids=id-Studio+initial");
    expect(await screen.findByText("Connecting")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stop device stream" }));
    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Stop device stream" })).toBeDisabled();
  });
});
