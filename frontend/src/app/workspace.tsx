"use client";

import { FormEvent, useEffect, useRef, useState } from "react";

type Configuration = {
  lensConfigured: boolean;
  tenantConfigured: boolean;
  openRouterConfigured: boolean;
};

type Tenant = {
  id: string;
  name: string;
  region: { id: string };
};

type Device = {
  id: string;
  name: string;
  connected: boolean;
  hardwareModel: string | null;
  productId: string | null;
  softwareVersion: string | null;
  softwareBuild: string | null;
  site: { id: string; name: string } | null;
  room: { id: string; name: string } | null;
};

type PlatformTenant = {
  id: string;
  name: string;
  region: { id: string } | null;
  memberCount: number | null;
  deviceCount: number | null;
  roomData: { total: number } | null;
};

type InsightScope = "DEVICE" | "ROOM";
type TimeScope = "DAY" | "WEEK" | "MONTH" | "QUARTER" | "YEAR";

type InsightChart = {
  series: Array<{
    name: string;
    data: Array<{
      count: number | null;
      total: number | null;
      x: string;
      y: number | null;
      z: number | null;
    }>;
  }>;
  meta: {
    topic: string;
    aggType: string;
    timeScope: string;
    increment: string;
    childCount: number;
    otherCount: number;
  } | null;
};

type Inventory = {
  tenant: Tenant;
  devices: Device[];
  pageInfo: {
    totalCount: number;
    countOnPage: number;
    nextToken: string | null;
    hasNextPage: boolean;
  };
};

type NavigationItem = {
  id: string;
  label: string;
};

const navigation: NavigationItem[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "controls", label: "Device Controls" },
  { id: "software", label: "Device Software" },
  { id: "monitoring", label: "Near Real-Time Monitoring" },
  { id: "insights", label: "Device & Room Insights" },
  { id: "inventory", label: "Inventory Reporting & Management" },
  { id: "platform", label: "Platform Management" },
];

const insightTopics: Record<InsightScope, string[]> = {
  DEVICE: [
    "Call Usage",
    "Devices Used",
    "Devices unused",
    "Offline devices",
    "Devices out of service",
  ],
  ROOM: [
    "Average meeting size",
    "Room usage",
    "Rooms scheduled but not used",
    "Recurring meetings with no participants",
    "Unscheduled room usage",
    "Meetings that run long",
    "Meetings that start late",
  ],
};

export function getPeriodStart(scope: TimeScope, now = new Date()): string {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  if (scope === "WEEK") {
    start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  } else if (scope === "MONTH") {
    start.setUTCDate(1);
  } else if (scope === "QUARTER") {
    start.setUTCMonth(Math.floor(start.getUTCMonth() / 3) * 3, 1);
  } else if (scope === "YEAR") {
    start.setUTCMonth(0, 1);
  }
  return start.toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }

  if (!response.ok) {
    const detail =
      typeof payload === "object" && payload !== null && "detail" in payload
        ? payload.detail
        : undefined;
    throw new Error(
      typeof detail === "string"
        ? detail
        : `The request failed with HTTP ${response.status}.`,
    );
  }
  return payload as T;
}

export default function Workspace() {
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [platformTenants, setPlatformTenants] = useState<PlatformTenant[] | null>(null);
  const [newTenantName, setNewTenantName] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState("dashboard");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState("name");
  const [sortDirection, setSortDirection] = useState("ASC");
  const [tokenHistory, setTokenHistory] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [monitorDeviceIds, setMonitorDeviceIds] = useState<string[]>([]);
  const [deviceStreamStatus, setDeviceStreamStatus] = useState("Stopped");
  const [deviceStreamUpdates, setDeviceStreamUpdates] = useState<Record<string, unknown>[]>([]);
  const [peopleCountStatus, setPeopleCountStatus] = useState("Stopped");
  const [peopleCountUpdates, setPeopleCountUpdates] = useState<Record<string, unknown>[]>([]);
  const [insightScope, setInsightScope] = useState<InsightScope>("DEVICE");
  const [insightTimeScope, setInsightTimeScope] = useState<TimeScope>("WEEK");
  const [insightTopic, setInsightTopic] = useState(insightTopics.DEVICE[0]);
  const [insightResult, setInsightResult] = useState<InsightChart | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deviceSocket = useRef<WebSocket | null>(null);
  const peopleCountSocket = useRef<WebSocket | null>(null);
  const availableDevices = inventory?.devices ?? [];
  const selectedDevice =
    availableDevices.find((device) => device.id === selectedDeviceId) ?? availableDevices[0];
  const currentDeviceId = selectedDevice?.id ?? "";

  useEffect(
    () => () => {
      deviceSocket.current?.close();
      peopleCountSocket.current?.close();
    },
    [],
  );

  useEffect(() => {
    let active = true;
    request<Configuration>("/api/config")
      .then((result) => {
        if (active) setConfiguration(result);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Unable to load configuration.");
        }
      })
      .finally(() => {
        if (active) setConfigLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeSection !== "platform" || !tenant) return;
    let active = true;
    request<{ tenants: PlatformTenant[] }>("/api/platform/tenants")
      .then((result) => {
        if (active) setPlatformTenants(result.tenants);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Unable to load platform data.");
        }
      });

    return () => {
      active = false;
    };
  }, [activeSection, tenant]);

  async function loadInventory(
    nextToken: string | null = null,
    searchValue = search,
    pageSize = 25,
  ): Promise<Inventory> {
    const params = new URLSearchParams({
      page_size: String(pageSize),
      sort_field: sortField,
      sort_direction: sortDirection,
    });
    if (searchValue.trim()) params.set("search", searchValue.trim());
    if (nextToken) params.set("next_token", nextToken);
    return request<Inventory>(`/api/inventory?${params.toString()}`);
  }

  function applyInventory(result: Inventory) {
    setInventory(result);
    setMonitorDeviceIds((current) => {
      const availableIds = new Set(result.devices.map((device) => device.id));
      const retained = current.filter((id) => availableIds.has(id));
      return retained.length
        ? retained
        : result.devices.slice(0, 5).map((device) => device.id);
    });
  }

  async function testConnection() {
    setConnecting(true);
    setError(null);
    try {
      const result = await request<{ connected: boolean; tenant: Tenant }>("/api/connect", {
        method: "POST",
      });
      setTenant(result.tenant);
      setLoadingInventory(true);
      const firstPage = await loadInventory(null, "", 100);
      applyInventory(firstPage);
      setTokenHistory([null]);
      setPageIndex(0);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to connect to Poly Lens.");
    } finally {
      setConnecting(false);
      setLoadingInventory(false);
    }
  }

  async function submitInventorySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoadingInventory(true);
    setError(null);
    try {
      const result = await loadInventory(null, search);
      applyInventory(result);
      setTokenHistory([null]);
      setPageIndex(0);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to load inventory.");
    } finally {
      setLoadingInventory(false);
    }
  }

  async function changePage(nextIndex: number, token: string | null) {
    setLoadingInventory(true);
    setError(null);
    try {
      const result = await loadInventory(token);
      applyInventory(result);
      setPageIndex(nextIndex);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to load inventory.");
    } finally {
      setLoadingInventory(false);
    }
  }

  async function goToNextPage() {
    const nextToken = inventory?.pageInfo.nextToken;
    if (!nextToken) return;
    const nextHistory = [...tokenHistory.slice(0, pageIndex + 1), nextToken];
    setTokenHistory(nextHistory);
    await changePage(nextHistory.length - 1, nextToken);
  }

  async function goToPreviousPage() {
    if (pageIndex === 0) return;
    const previousIndex = pageIndex - 1;
    await changePage(previousIndex, tokenHistory[previousIndex]);
  }

  async function rebootSelectedDevice() {
    const device = selectedDevice;
    if (!device || !window.confirm(`Reboot ${device.name}? This ends active calls.`)) return;
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      await request("/api/device-controls/reboot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: device.id }),
      });
      setActionMessage(`Reboot requested for ${device.name}.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to reboot device.");
    } finally {
      setActionBusy(false);
    }
  }

  async function renameSelectedDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const device = selectedDevice;
    const name = (deviceName ?? device?.name ?? "").trim();
    if (!device || !name) return;
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      const result = await request<{ name: string }>("/api/device-controls/device-name", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: device.id, name }),
      });
      setInventory((current) =>
        current
          ? {
              ...current,
              devices: current.devices.map((item) =>
                item.id === device.id ? { ...item, name: result.name } : item,
              ),
            }
          : current,
      );
      setDeviceName(result.name);
      setActionMessage(`Device name updated to ${result.name}.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to update device name.");
    } finally {
      setActionBusy(false);
    }
  }

  async function updateSelectedDeviceSoftware() {
    const device = selectedDevice;
    if (!device || !window.confirm(`Request an operating system update for ${device.name}?`)) {
      return;
    }
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      await request("/api/device-software/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: device.id }),
      });
      setActionMessage(`Operating system update requested for ${device.name}.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to update device software.");
    } finally {
      setActionBusy(false);
    }
  }

  async function createTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newTenantName.trim();
    if (!name || !window.confirm(`Create the Lens tenant “${name}”?`)) return;
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      const created = await request<PlatformTenant>("/api/platform/tenants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setPlatformTenants((current) => [...(current ?? []), created]);
      setNewTenantName("");
      setActionMessage(`Tenant ${created.name} created.`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to create tenant.");
    } finally {
      setActionBusy(false);
    }
  }

  function startStream(
    socketRef: { current: WebSocket | null },
    path: string,
    setStatus: (status: string) => void,
    onUpdate: (update: Record<string, unknown>) => void,
  ) {
    socketRef.current?.close();
    setStatus("Connecting");
    setError(null);
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${window.location.host}${path}`);
    socketRef.current = socket;
    socket.onopen = () => setStatus("Live");
    socket.onmessage = (event) => {
      let payload: unknown;
      try {
        payload = JSON.parse(String(event.data));
      } catch {
        setError("The monitoring service sent an invalid update.");
        return;
      }
      if (!isRecord(payload)) return;
      if (payload.type === "error") {
        setError(
          typeof payload.message === "string"
            ? payload.message
            : "The Lens subscription failed.",
        );
        socket.close();
        return;
      }
      const data = isRecord(payload.data) ? payload.data : null;
      if (!data) return;
      const update = data.deviceStream ?? data.peopleCountStream;
      if (isRecord(update)) onUpdate(update);
    };
    socket.onerror = () => {
      setError("Unable to connect to the Lens monitoring stream.");
      setStatus("Error");
    };
    socket.onclose = () => {
      if (socketRef.current === socket) socketRef.current = null;
      setStatus("Stopped");
    };
  }

  function startDeviceMonitoring() {
    if (monitorDeviceIds.length === 0) {
      setError("Select at least one device to monitor.");
      return;
    }
    const params = new URLSearchParams({ device_ids: monitorDeviceIds.join(",") });
    startStream(
      deviceSocket,
      `/api/monitoring/device-status?${params}`,
      setDeviceStreamStatus,
      (update) => setDeviceStreamUpdates((current) => [update, ...current].slice(0, 20)),
    );
  }

  function startPeopleCountMonitoring() {
    const roomIds = [
      ...new Set(
        monitorDeviceIds
          .map((id) => availableDevices.find((device) => device.id === id)?.room?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (roomIds.length === 0) {
      setError("Select a device assigned to a room to monitor people count.");
      return;
    }
    const params = new URLSearchParams({ room_ids: roomIds.join(",") });
    startStream(
      peopleCountSocket,
      `/api/monitoring/people-count?${params}`,
      setPeopleCountStatus,
      (update) => setPeopleCountUpdates((current) => [update, ...current].slice(0, 20)),
    );
  }

  async function loadInsights() {
    const target =
      insightScope === "DEVICE" ? selectedDevice : selectedDevice?.room;
    if (!target) {
      setError(
        insightScope === "ROOM"
          ? "Select a device assigned to a room to view room insights."
          : "Select a device to view insights.",
      );
      return;
    }
    const params = new URLSearchParams({
      target_id: target.id,
      location_scope: insightScope,
      time_scope: insightTimeScope,
      time_start: getPeriodStart(insightTimeScope),
      topic: insightTopic,
    });
    setInsightLoading(true);
    setInsightResult(null);
    setError(null);
    try {
      const result = await request<InsightChart>(`/api/insights?${params}`);
      setInsightResult(result);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to load Lens insights.");
    } finally {
      setInsightLoading(false);
    }
  }

  const currentSection = navigation.find((item) => item.id === activeSection);
  const onlineDevices = availableDevices.filter((device) => device.connected);
  const offlineDevices = availableDevices.filter((device) => !device.connected);
  const connectedCount = inventory?.devices.filter((device) => device.connected).length ?? 0;
  const disconnectedCount = (inventory?.devices.length ?? 0) - connectedCount;

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">PL</span>
          <div>
            <strong>Poly Lens</strong>
            <span>Device management</span>
          </div>
        </div>
        <nav className="primary-nav" aria-label="Primary navigation">
          {navigation.map((item) => (
            <button
              aria-current={activeSection === item.id ? "page" : undefined}
              className={activeSection === item.id ? "nav-item active" : "nav-item"}
              disabled={!tenant}
              key={item.id}
              onClick={() => {
                setActiveSection(item.id);
                setError(null);
              }}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className={tenant ? "status-dot connected" : "status-dot"} />
          {tenant ? "Connected" : "Not connected"}
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <p className="eyebrow">POLY LENS MANAGEMENT</p>
            <h1>{currentSection?.label ?? "Dashboard"}</h1>
          </div>
          {tenant && (
            <div className="tenant-badge">
              <span>{tenant.name}</span>
              <small>{tenant.region.id}</small>
            </div>
          )}
        </header>

        {error && <div className="error-banner" role="alert">{error}</div>}
        {actionMessage && <div className="success-banner" role="status">{actionMessage}</div>}

        {configLoading ? (
          <p role="status">Loading configuration…</p>
        ) : !tenant ? (
          <section className="connect-card" aria-labelledby="connect-heading">
            <div className="connect-icon" aria-hidden="true">L</div>
            <h2 id="connect-heading">Connect to your Lens tenant</h2>
            <p>
              Lens credentials and the tenant ID are read securely from the project
              <code> .env </code>
              file. The secret values are never shown in the browser.
            </p>
            {configuration?.lensConfigured && configuration.tenantConfigured ? (
              <button
                className="primary-button"
                disabled={connecting}
                onClick={testConnection}
                type="button"
              >
                {connecting ? "Connecting…" : "Test Lens connection"}
              </button>
            ) : (
              <p className="configuration-warning">
                Configure LENS_CLIENT_ID, LENS_CLIENT_SECRET, and LENS_TENANT_ID
                before connecting.
              </p>
            )}
          </section>
        ) : activeSection === "dashboard" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Device overview</h2>
                <p>Current inventory and connection status for the configured tenant.</p>
              </div>
              <button
                className="secondary-button"
                disabled={loadingInventory}
                onClick={() => void changePage(0, null)}
                type="button"
              >
                Refresh
              </button>
            </div>
            {inventory ? (
              <>
                <div className="metric-grid">
                  <Metric label="Total devices" value={inventory.pageInfo.totalCount} />
                  <Metric label="Online on this page" value={connectedCount} />
                  <Metric label="Offline on this page" value={disconnectedCount} />
                  <Metric label="Loaded devices" value={inventory.pageInfo.countOnPage} />
                </div>
                <p className="subtle-note">
                  Connection totals reflect the loaded inventory page.
                </p>
                <DeviceTable devices={onlineDevices.slice(0, 8)} />
                {offlineDevices.length > 0 && (
                  <details className="offline-devices">
                    <summary>Show offline devices ({offlineDevices.length})</summary>
                    <DeviceTable devices={offlineDevices} />
                  </details>
                )}
                <button
                  className="text-button"
                  onClick={() => setActiveSection("inventory")}
                  type="button"
                >
                  Browse inventory
                </button>
              </>
            ) : (
              <p role="status">Loading device overview…</p>
            )}
          </section>
        ) : activeSection === "inventory" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Device inventory</h2>
                <p>Search and browse devices in {tenant.name}.</p>
              </div>
            </div>
            <form className="inventory-filters" onSubmit={submitInventorySearch}>
              <label>
                Device name
                <input
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search device names"
                  type="search"
                  value={search}
                />
              </label>
              <label>
                Sort by
                <select onChange={(event) => setSortField(event.target.value)} value={sortField}>
                  <option value="name">Name</option>
                  <option value="id">Device ID</option>
                  <option value="hardwareModel">Hardware model</option>
                  <option value="softwareVersion">Software version</option>
                </select>
              </label>
              <label>
                Direction
                <select
                  onChange={(event) => setSortDirection(event.target.value)}
                  value={sortDirection}
                >
                  <option value="ASC">Ascending</option>
                  <option value="DESC">Descending</option>
                </select>
              </label>
              <button className="primary-button" disabled={loadingInventory} type="submit">
                Search
              </button>
            </form>
            {loadingInventory ? (
              <p role="status">Loading inventory…</p>
            ) : inventory ? (
              <>
                <p className="result-count">
                  {inventory.pageInfo.totalCount} devices
                  {inventory.pageInfo.countOnPage > 0 &&
                    ` · ${inventory.pageInfo.countOnPage} on this page`}
                </p>
                <DeviceTable devices={inventory.devices} />
                <div className="pagination">
                  <button
                    className="secondary-button"
                    disabled={pageIndex === 0 || loadingInventory}
                    onClick={goToPreviousPage}
                    type="button"
                  >
                    Previous
                  </button>
                  <span>Page {pageIndex + 1}</span>
                  <button
                    className="secondary-button"
                    disabled={!inventory.pageInfo.hasNextPage || loadingInventory}
                    onClick={goToNextPage}
                    type="button"
                  >
                    Next
                  </button>
                </div>
              </>
            ) : (
              <p role="status">No inventory data loaded.</p>
            )}
          </section>
        ) : activeSection === "controls" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Device controls</h2>
                <p>Manage a device in the currently loaded inventory page.</p>
              </div>
            </div>
            {availableDevices.length > 0 ? (
              <>
                <label className="action-field">
                  Device
                  <select
                    onChange={(event) => {
                      setSelectedDeviceId(event.target.value);
                      setDeviceName(null);
                    }}
                    value={currentDeviceId}
                  >
                    {availableDevices.map((device) => (
                      <option key={device.id} value={device.id}>
                        {device.name} ({device.id})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="action-row">
                  <button
                    className="primary-button"
                    disabled={actionBusy}
                    onClick={rebootSelectedDevice}
                    type="button"
                  >
                    Reboot selected device
                  </button>
                </div>
                <form className="action-form" onSubmit={renameSelectedDevice}>
                  <label className="action-field">
                    Device name
                    <input
                      onChange={(event) => setDeviceName(event.target.value)}
                      required
                      value={deviceName ?? selectedDevice?.name ?? ""}
                    />
                  </label>
                  <button className="secondary-button" disabled={actionBusy} type="submit">
                    Save name
                  </button>
                </form>
                <p className="subtle-note">
                  Rebooting immediately ends active calls and takes the device offline during boot.
                </p>
              </>
            ) : (
              <p className="empty-state">No devices are loaded. Refresh the dashboard first.</p>
            )}
          </section>
        ) : activeSection === "software" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Device software</h2>
                <p>Current software versions and builds from the loaded inventory.</p>
              </div>
            </div>
            {selectedDevice ? (
              <>
                <div className="software-summary">
                  <p><span>Device</span><strong>{selectedDevice.name}</strong></p>
                  <p><span>Hardware model</span><strong>{selectedDevice.hardwareModel ?? "—"}</strong></p>
                  <p><span>Product ID</span><strong>{selectedDevice.productId ?? "—"}</strong></p>
                  <p><span>Software version</span><strong>{selectedDevice.softwareVersion ?? "—"}</strong></p>
                  <p><span>Software build</span><strong>{selectedDevice.softwareBuild ?? "—"}</strong></p>
                </div>
                <label className="action-field">
                  Device
                  <select
                    onChange={(event) => {
                      setSelectedDeviceId(event.target.value);
                      setDeviceName(null);
                    }}
                    value={currentDeviceId}
                  >
                    {availableDevices.map((device) => (
                      <option key={device.id} value={device.id}>{device.name}</option>
                    ))}
                  </select>
                </label>
                <div className="action-row">
                  <button
                    className="primary-button"
                    disabled={actionBusy}
                    onClick={updateSelectedDeviceSoftware}
                    type="button"
                  >
                    Request operating system update
                  </button>
                </div>
              </>
            ) : (
              <p className="empty-state">No devices are loaded.</p>
            )}
          </section>
        ) : activeSection === "monitoring" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Live device monitoring</h2>
                <p>Stream status changes for selected devices and people counts for assigned rooms.</p>
              </div>
            </div>
            {availableDevices.length > 0 ? (
              <>
                <fieldset className="monitor-device-list">
                  <legend>Devices to monitor</legend>
                  {availableDevices.map((device) => (
                    <label key={device.id}>
                      <input
                        checked={monitorDeviceIds.includes(device.id)}
                        onChange={(event) =>
                          setMonitorDeviceIds((current) =>
                            event.target.checked
                              ? [...current, device.id]
                              : current.filter((id) => id !== device.id),
                          )
                        }
                        type="checkbox"
                      />
                      <span>{device.name}</span>
                      <small>{device.room?.name ?? "No room assigned"}</small>
                    </label>
                  ))}
                </fieldset>
                <div className="monitor-stream">
                  <div className="stream-heading">
                    <div>
                      <h3>Device status</h3>
                      <span className="stream-status">{deviceStreamStatus}</span>
                    </div>
                    <div className="action-row">
                      <button
                        className="primary-button"
                        disabled={deviceStreamStatus === "Connecting" || monitorDeviceIds.length === 0}
                        onClick={startDeviceMonitoring}
                        type="button"
                      >
                        Start device stream
                      </button>
                      <button
                        className="secondary-button"
                        disabled={deviceStreamStatus === "Stopped"}
                        onClick={() => deviceSocket.current?.close()}
                        type="button"
                      >
                        Stop device stream
                      </button>
                    </div>
                  </div>
                  {deviceStreamUpdates.length > 0 && (
                    <ul className="stream-updates">
                      {deviceStreamUpdates.map((update, index) => (
                        <li key={`${String(update.id ?? update.name ?? "device")}-${index}`}>
                          <strong>{String(update.name ?? update.id ?? "Device")}</strong>
                          <span>{update.connected === true ? "Online" : "Offline"}</span>
                          {typeof update.softwareVersion === "string" && (
                            <small>Software {update.softwareVersion}</small>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="monitor-stream">
                  <div className="stream-heading">
                    <div>
                      <h3>Room people count</h3>
                      <span className="stream-status">{peopleCountStatus}</span>
                    </div>
                    <div className="action-row">
                      <button
                        className="primary-button"
                        disabled={peopleCountStatus === "Connecting" || monitorDeviceIds.length === 0}
                        onClick={startPeopleCountMonitoring}
                        type="button"
                      >
                        Start people-count stream
                      </button>
                      <button
                        className="secondary-button"
                        disabled={peopleCountStatus === "Stopped"}
                        onClick={() => peopleCountSocket.current?.close()}
                        type="button"
                      >
                        Stop people-count stream
                      </button>
                    </div>
                  </div>
                  <p className="subtle-note">
                    Requires Lens Pro for Rooms, Poly+ Enterprise, Elite, or Managed
                    Collaboration Services, plus supported room devices.
                  </p>
                  {peopleCountUpdates.length > 0 && (
                    <ul className="stream-updates">
                      {peopleCountUpdates.map((update, index) => (
                        <li key={`${String(update.roomId ?? "room")}-${index}`}>
                          <strong>Room {String(update.roomId ?? "update")}</strong>
                          <span>{String(update.count ?? "—")} people</span>
                          {typeof update.updatedAt === "string" && (
                            <small>{new Date(update.updatedAt).toLocaleString()}</small>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ) : (
              <p className="empty-state">No devices are loaded. Refresh the dashboard first.</p>
            )}
          </section>
        ) : activeSection === "insights" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Device and room insights</h2>
                <p>Query documented Lens insight topics over an aligned time period.</p>
              </div>
            </div>
            {selectedDevice ? (
              <>
                <div className="insight-filters">
                  <label>
                    Device
                    <select
                      onChange={(event) => setSelectedDeviceId(event.target.value)}
                      value={currentDeviceId}
                    >
                      {availableDevices.map((device) => (
                        <option key={device.id} value={device.id}>{device.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Location scope
                    <select
                      onChange={(event) => {
                        const scope = event.target.value as InsightScope;
                        setInsightScope(scope);
                        setInsightTopic(insightTopics[scope][0]);
                      }}
                      value={insightScope}
                    >
                      <option value="DEVICE">Device</option>
                      <option value="ROOM">Room</option>
                    </select>
                  </label>
                  <label>
                    Insight topic
                    <select
                      onChange={(event) => setInsightTopic(event.target.value)}
                      value={insightTopic}
                    >
                      {insightTopics[insightScope].map((topic) => (
                        <option key={topic} value={topic}>{topic}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Time range
                    <select
                      onChange={(event) => setInsightTimeScope(event.target.value as TimeScope)}
                      value={insightTimeScope}
                    >
                      <option value="DAY">Day</option>
                      <option value="WEEK">Week</option>
                      <option value="MONTH">Month</option>
                      <option value="QUARTER">Quarter</option>
                      <option value="YEAR">Year</option>
                    </select>
                  </label>
                </div>
                <p className="subtle-note">
                  Target: {insightScope === "DEVICE"
                    ? selectedDevice.name
                    : selectedDevice.room?.name ?? "No room assigned"}
                  {insightScope === "ROOM" && !selectedDevice.room
                    ? " — select a device assigned to a room."
                    : ""}
                </p>
                {insightScope === "ROOM" &&
                  ["Rooms scheduled but not used", "Recurring meetings with no participants",
                    "Unscheduled room usage", "Meetings that run long", "Meetings that start late"].includes(insightTopic) && (
                    <p className="subtle-note">
                      Meeting behavior insights require Office 365 Calendar integration for the room.
                    </p>
                  )}
                <button
                  className="primary-button"
                  disabled={insightLoading || (insightScope === "ROOM" && !selectedDevice.room)}
                  onClick={() => void loadInsights()}
                  type="button"
                >
                  {insightLoading ? "Loading insights…" : "Load insights"}
                </button>
                {insightResult && (
                  <div className="insight-results">
                    {insightResult.meta && (
                      <p className="subtle-note">
                        {insightResult.meta.aggType} · {insightResult.meta.increment} intervals ·{" "}
                        {insightResult.meta.childCount} contributing devices or rooms
                      </p>
                    )}
                    {insightResult.series.length > 0 ? (
                      insightResult.series.map((series) => (
                        <div className="table-scroll" key={series.name}>
                          <h3>{series.name}</h3>
                          <table>
                            <thead><tr><th>Date</th><th>Value</th></tr></thead>
                            <tbody>
                              {series.data.map((point) => (
                                <tr key={point.x}>
                                  <td>{new Date(point.x).toLocaleDateString()}</td>
                                  <td>{point.y ?? point.count ?? "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ))
                    ) : (
                      <p className="empty-state">No insight data is available for this selection.</p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="empty-state">No devices are loaded.</p>
            )}
          </section>
        ) : activeSection === "platform" ? (
          <section className="content-section">
            <div className="section-heading">
              <div>
                <h2>Platform management</h2>
                <p>Accessible Lens tenants and tenant-level inventory counts.</p>
              </div>
            </div>
            {platformTenants ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Tenant</th>
                      <th>Region</th>
                      <th>Members</th>
                      <th>Devices</th>
                      <th>Rooms</th>
                    </tr>
                  </thead>
                  <tbody>
                    {platformTenants.map((item) => (
                      <tr key={item.id}>
                        <td><strong>{item.name}</strong><small>{item.id}</small></td>
                        <td>{item.region?.id ?? "—"}</td>
                        <td>{item.memberCount ?? "—"}</td>
                        <td>{item.deviceCount ?? "—"}</td>
                        <td>{item.roomData?.total ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p role="status">Loading accessible tenants…</p>
            )}
            <form className="action-form" onSubmit={createTenant}>
              <label className="action-field">
                New tenant name
                <input
                  onChange={(event) => setNewTenantName(event.target.value)}
                  required
                  value={newTenantName}
                />
              </label>
              <button className="primary-button" disabled={actionBusy} type="submit">
                Create tenant
              </button>
            </form>
          </section>
        ) : (
          <section className="content-section placeholder-section">
            <h2>{currentSection?.label}</h2>
            <p>This area will be enabled in a following implementation phase.</p>
          </section>
        )}
      </main>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <article className="metric-card">
      <span>{label}</span>
      <strong>{value.toLocaleString()}</strong>
    </article>
  );
}

function DeviceTable({ devices }: { devices: Device[] }) {
  if (devices.length === 0) {
    return <p className="empty-state">No devices match this search.</p>;
  }

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Device</th>
            <th>Model</th>
            <th>Software</th>
            <th>Site / room</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((device) => (
            <tr key={device.id}>
              <td>
                <strong>{device.name}</strong>
                <small>{device.id}</small>
              </td>
              <td>{device.hardwareModel ?? "—"}</td>
              <td>
                {device.softwareVersion ?? "—"}
                {device.softwareBuild && <small>Build {device.softwareBuild}</small>}
              </td>
              <td>
                {[device.site?.name, device.room?.name].filter(Boolean).join(" / ") || "—"}
              </td>
              <td>
                <span className={device.connected ? "device-status online" : "device-status offline"}>
                  {device.connected ? "Online" : "Offline"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
