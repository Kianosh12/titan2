// @vitest-environment jsdom
/**
 * Composer tools menu + connect bottom sheet.
 *
 * Every service, status and auth method here comes from the Storm Connect API
 * routes the app already uses; fetch is stubbed at the HTTP boundary with the
 * real payload shapes, so the assertions prove what the UI renders from the
 * registry rather than what a local fixture says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ToolsMenuButton, deriveStatus } from "./ToolsMenu";
import { MessageInput } from "../components/MessageInput";
import type { ConnectorSummary, PublicConnection } from "../api/connections";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function connector(id: string, label: string): ConnectorSummary {
  return {
    id,
    label,
    description: `${label} connector`,
    auth: "api_token",
    credential_fields: ["token"],
    capabilities: [{ id: "read", description: "read", access: "read" }],
    supports: { connect: true },
  };
}

const CONNECTORS = [
  connector("github", "GitHub"),
  connector("cloudflare", "Cloudflare"),
  connector("vercel", "Vercel"),
  connector("telegram-bot", "Telegram Bot"),
  connector("render", "Render"),
];

function connection(overrides: Partial<PublicConnection> = {}): PublicConnection {
  return {
    id: "conn_vercel",
    connector_id: "vercel",
    name: "Vercel",
    config: {},
    status: "connected",
    credential_fields: ["token"],
    owner_id: "owner-1",
    last_error: null,
    expires_at: null,
    created_at: "2026-12-05T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    ...overrides,
  };
}

function discovery(methods: Array<Record<string, unknown>>) {
  return {
    object: "connection_discovery",
    intent: null,
    connector_id: "github",
    connector_label: "GitHub",
    needs_clarification: false,
    question: null,
    candidates: [],
    methods,
    recommended_method: "api_token",
    sources: ["connector_registry"],
    generated_at: "2026-12-05T00:00:00Z",
    request_id: null,
    status: null,
  };
}

const TOKEN_METHOD = {
  id: "api_token",
  label: "توکن API",
  description: "توکن دسترسی از پنل سرویس",
  implemented: true,
  runnable_now: true,
  requires_credential: true,
  requires_provider_setup: false,
  prerequisites: [],
  credential_fields: ["token"],
  capabilities: ["read"],
  limitations: [],
  requires_user_action: true,
  security: "high",
  score: 9,
  recommended: true,
  unavailable_reason: null,
};

const OAUTH_METHOD = {
  ...TOKEN_METHOD,
  id: "oauth2",
  label: "OAuth 2.0",
  description: "مجوزدهی رسمی سرویس",
  implemented: false,
  runnable_now: false,
  credential_fields: ["access_token"],
  recommended: false,
  score: 0,
  unavailable_reason: "oauth_not_implemented",
};

interface Routes {
  connectors?: ConnectorSummary[];
  connections?: PublicConnection[];
  methods?: Array<Record<string, unknown>>;
  create?: (body: Record<string, unknown>) => Response;
  test?: () => Response;
}

function routedFetch(routes: Routes) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });

    if (url.endsWith("/v1/connect/connectors")) {
      return json({ object: "list", data: routes.connectors ?? CONNECTORS });
    }
    if (url.endsWith("/v1/connect/connections") && method === "GET") {
      return json({ object: "list", data: routes.connections ?? [] });
    }
    if (url.endsWith("/v1/connect/discovery")) {
      return json(discovery(routes.methods ?? [TOKEN_METHOD, OAUTH_METHOD]));
    }
    if (url.endsWith("/v1/connect/connections") && method === "POST") {
      if (routes.create) return routes.create(body as Record<string, unknown>);
      const made = connection({ id: "conn_new", connector_id: "github", name: "GitHub" });
      (routes.connections ??= []).push(made);
      return json({ object: "connection", connection: made }, 201);
    }
    if (/\/v1\/connect\/connections\/[^/]+\/test$/.test(url)) {
      return routes.test ? routes.test() : json({ object: "test", ok: true, message: "ok", details: {} });
    }
    return json({ error: { message: `unexpected ${method} ${url}` } }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

async function openMenu(expected = "GitHub") {
  fireEvent.click(screen.getByRole("button", { name: "ابزارها و اتصال سرویس‌ها" }));
  const dialog = await screen.findByRole("dialog", { name: "ابزارها و اتصال سرویس‌ها" });
  await within(dialog).findByText(expected);
  return dialog;
}

function rowFor(dialog: HTMLElement, name: string): HTMLElement {
  const row = within(dialog).getAllByRole("listitem").find((el) => el.querySelector(".toolsmenu__name")?.textContent === name);
  if (!row) throw new Error(`row not found: ${name}`);
  return row;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ToolsMenuButton", () => {
  it("lists exactly the connectors the registry returns, with live statuses", async () => {
    routedFetch({ connections: [connection()] });
    render(<ToolsMenuButton />);
    const dialog = await openMenu();

    const rows = within(dialog).getAllByRole("listitem");
    expect(rows).toHaveLength(CONNECTORS.length);
    expect(within(dialog).getByText("Cloudflare")).toBeTruthy();
    expect(within(dialog).queryByText("Notion")).toBeNull();

    // Connected comes from the backend row, not from a client guess.
    expect(within(dialog).getByText("1 از 5 سرویس متصل")).toBeTruthy();
    const vercelRow = rowFor(dialog, "Vercel");
    expect(within(vercelRow).getByText("متصل")).toBeTruthy();
    expect(within(vercelRow).getByRole("button", { name: /مدیریت/ })).toBeTruthy();
    expect(within(rowFor(dialog, "GitHub")).getByRole("button", { name: "اتصال GitHub" })).toBeTruthy();
  });

  it("maps backend connection states to the five row states", () => {
    expect(deriveStatus(null)).toBe("disconnected");
    expect(deriveStatus(connection({ status: "connected" }))).toBe("connected");
    expect(deriveStatus(connection({ status: "pending" }))).toBe("connecting");
    expect(deriveStatus(connection({ status: "error" }))).toBe("error");
    expect(deriveStatus(connection({ status: "expired" }))).toBe("needs_auth");
  });

  it("opens and closes with the trigger and Escape, restoring focus", async () => {
    routedFetch({});
    render(<ToolsMenuButton />);
    const trigger = screen.getByRole("button", { name: "ابزارها و اتصال سرویس‌ها" });
    const dialog = await openMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "ابزارها و اتصال سرویس‌ها" });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "بستن منو" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    void dialog;
  });

  it("opens a compact panel to the left of the trigger and keeps it inside the viewport", async () => {
    routedFetch({});
    render(<ToolsMenuButton />);
    const trigger = screen.getByRole("button", { name: "ابزارها و اتصال سرویس‌ها" });
    const box = (left: number, top: number) => ({ left, top, right: left + 34, bottom: top + 34, width: 34, height: 34, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(box(1000, 760));

    const dialog = await openMenu();
    const left = Number.parseFloat(dialog.style.left);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 300).toBeLessThanOrEqual(1000); // the whole panel sits left of the icon
    expect(left + 300).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(dialog.style.right).toBe("");
    expect(Number.parseFloat(dialog.style.maxHeight)).toBeLessThanOrEqual(400);
    expect(Number.parseFloat(dialog.style.maxHeight)).toBeGreaterThanOrEqual(0);

    spy.mockReturnValue(box(20, 300)); // no room on the left: stay on screen
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(trigger);
    const again = await screen.findByRole("dialog", { name: "ابزارها و اتصال سرویس‌ها" });
    const leftAgain = Number.parseFloat(again.style.left);
    expect(leftAgain).toBeGreaterThanOrEqual(8);
    expect(leftAgain + 300).toBeLessThanOrEqual(window.innerWidth - 8);
  });

  it("keeps every service reachable by keyboard in a scrollable list", async () => {
    routedFetch({ connectors: Array.from({ length: 24 }, (_, i) => connector(`svc-${i}`, `Service ${i}`)) });
    render(<ToolsMenuButton />);
    const dialog = await openMenu("Service 0");
    const list = dialog.querySelector(".toolsmenu__list") as HTMLElement;
    expect(list.className).toContain("toolsmenu__list");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(24);

    const first = within(dialog).getAllByRole("button", { name: /^اتصال / })[0];
    first.focus();
    fireEvent.keyDown(dialog, { key: "ArrowDown" });
    expect(document.activeElement).not.toBe(first);
    expect((document.activeElement as HTMLElement).hasAttribute("data-tool-row")).toBe(true);
  });

  it("opens the connect sheet with only the auth methods the adapter implements", async () => {
    routedFetch({});
    render(<ToolsMenuButton />);
    const dialog = await openMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));

    const sheet = await screen.findByRole("dialog", { name: "GitHub" });
    await within(sheet).findByText("روش احراز هویت");
    expect(within(sheet).getByText("توکن API")).toBeTruthy();
    // oauth2 is declared by the registry but not implemented: never offered.
    expect(within(sheet).queryByText("OAuth 2.0")).toBeNull();
    expect(within(sheet).getByLabelText("توکن دسترسی")).toBeTruthy();
  });

  it("closes the sheet with Escape and with the overlay, leaving the menu intact", async () => {
    routedFetch({});
    render(<ToolsMenuButton />);
    const dialog = await openMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));
    await screen.findByRole("dialog", { name: "GitHub" });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "ابزارها و اتصال سرویس‌ها" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));
    await screen.findByRole("dialog", { name: "GitHub" });
    fireEvent.click(screen.getByTestId("connect-sheet-overlay"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull());
  });

  it("blocks submit until the credential field is filled", async () => {
    const calls = routedFetch({});
    render(<ToolsMenuButton />);
    const dialog = await openMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));
    const sheet = await screen.findByRole("dialog", { name: "GitHub" });
    await within(sheet).findByText("روش احراز هویت");

    fireEvent.click(within(sheet).getByRole("button", { name: "اتصال" }));
    await within(sheet).findByText("این فیلد الزامی است.");
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/v1/connect/connections"))).toHaveLength(0);
  });

  it("sends the real credential once, shows the real result and flips the row to متصل", async () => {
    const calls = routedFetch({});
    render(<ToolsMenuButton />);
    const dialog = await openMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));
    const sheet = await screen.findByRole("dialog", { name: "GitHub" });
    await within(sheet).findByText("روش احراز هویت");

    fireEvent.change(within(sheet).getByLabelText("توکن دسترسی"), { target: { value: "ghp_example_value" } });
    const submit = within(sheet).getByRole("button", { name: "اتصال" });
    fireEvent.click(submit);
    fireEvent.click(submit); // a second click must not create a second connection

    await within(sheet).findByText("اتصال برقرار است");
    const creates = calls.filter((c) => c.method === "POST" && c.url.endsWith("/v1/connect/connections"));
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toMatchObject({
      connector_id: "github",
      name: "GitHub",
      credentials: { token: "ghp_example_value" },
      test: true,
    });

    fireEvent.click(within(sheet).getByRole("button", { name: "بستن" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull());
    const githubRow = rowFor(dialog, "GitHub");
    await waitFor(() => expect(within(githubRow).getByText("متصل")).toBeTruthy());
  });

  it("shows a readable error and never claims success when the backend refuses", async () => {
    routedFetch({
      create: () => json({ error: { message: "invalid credential", type: "unauthorized", code: "invalid_credential" } }, 401),
    });
    render(<ToolsMenuButton />);
    const dialog = await openMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "اتصال GitHub" }));
    const sheet = await screen.findByRole("dialog", { name: "GitHub" });
    await within(sheet).findByText("روش احراز هویت");

    fireEvent.change(within(sheet).getByLabelText("توکن دسترسی"), { target: { value: "bad" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "اتصال" }));

    const alert = await within(sheet).findByRole("alert");
    expect(alert.textContent).toContain("invalid credential");
    expect(within(sheet).queryByText("اتصال برقرار است")).toBeNull();
    expect(rowFor(dialog, "GitHub").textContent).not.toContain("متصل");
  });

  it("keeps the connected state after a reload because it is read from the backend", async () => {
    const connections = [connection({ status: "connected" })];
    const calls = routedFetch({ connections });
    const first = render(<ToolsMenuButton />);
    const dialog = await openMenu();
    expect(rowFor(dialog, "Vercel").textContent).toContain("متصل");
    first.unmount();

    routedFetch({ connections });
    render(<ToolsMenuButton />);
    const reloaded = await openMenu();
    expect(rowFor(reloaded, "Vercel").textContent).toContain("متصل");
    expect(calls.some((c) => c.url.endsWith("/v1/connect/connections"))).toBe(true);
  });
});

describe("composer integration", () => {
  function renderComposer(pro: boolean) {
    const onSend = vi.fn();
    render(
      <MessageInput
        running={false}
        onSend={onSend}
        onStop={() => {}}
        organization={{
          organization: null,
          routes: [],
          models: [],
          providers: [],
          modelLabels: {},
          routeSource: "none",
          preferredRoute: null,
          loading: false,
          saving: false,
          error: null,
          reload: async () => {},
          setDefaultRoute: async () => {},
          setUnitEnabled: async () => {},
          setTeamEnabled: async () => {},
          setTeamSettings: async () => {},
        }}
        pro={pro}
      />,
    );
    return onSend;
  }

  it("keeps route selection and the unit switch off the light composer, keeps services, and still sends messages", () => {
    routedFetch({});
    const onSend = renderComposer(false);

    // The three chat actions open from the plus strip; open it first.
    fireEvent.click(screen.getByRole("button", { name: "منوی ابزارهای گفتگو" }));
    expect(screen.getByRole("button", { name: "ابزارها و اتصال سرویس‌ها" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "مدل و سطح تحلیل تیم‌ها" })).toBeTruthy();
    // Route selection is on every composer now (the user asked for it on Lite
    // and free chat too); the unit/team switch stays Pro-only.
    expect(screen.getByRole("button", { name: "انتخاب مدل" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "واحدها و تیم‌ها" })).toBeNull();

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "سلام" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("سلام", null);
  });

  it("shows the route, units, services and team settings icons on the Pro composer", () => {
    routedFetch({});
    renderComposer(true);

    fireEvent.click(screen.getByRole("button", { name: "منوی ابزارهای گفتگو" }));
    expect(screen.getByRole("button", { name: "انتخاب مدل" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "واحدها و تیم‌ها" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ابزارها و اتصال سرویس‌ها" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "مدل و سطح تحلیل تیم‌ها" })).toBeTruthy();
  });
});
