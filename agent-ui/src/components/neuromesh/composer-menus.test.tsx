// @vitest-environment jsdom
/**
 * The three composer menus, against a stubbed organization controller.
 *
 * What is proven here is the contract each menu has with the controller the app
 * really passes in: only connected routes are offered, every switch and field
 * writes through the controller (which persists to the mission host), and one
 * team's open panel never touches another team.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerModelMenu } from "./ComposerModelMenu";
import { ComposerTeamSettingsMenu } from "./ComposerTeamSettingsMenu";
import { ComposerUnitsMenu } from "./ComposerUnitsMenu";
import type { OrganizationController } from "../../hooks/useNeuromeshOrganization";
import type { NeuromeshOrganization, NeuromeshProvider } from "../../api/neuromesh";

const freepiProvider: NeuromeshProvider = {
  id: "freepi",
  name: "FreePi",
  integration: "cli",
  lifecycle: "ready",
  models: ["freepi:particle", "freepi:deepseek-v4.1-flash", "freepi:glm-5.3-flash"],
  models_known: true,
  available: true,
  labels: {
    "freepi:particle": "Particle-1",
    "freepi:deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
    "freepi:glm-5.3-flash": "GLM 5.3 Flash",
  },
};

const organization: NeuromeshOrganization = {
  object: "neuromesh.organization",
  revision: 4,
  updated_at: "2026-12-07T00:00:00.000Z",
  default_route: "freepi:particle",
  units: [
    {
      unit_id: "unit-analysis",
      title: "واحد تحلیل",
      enabled: true,
      teams: [
        { domain: "analysis", title: "تیم تحلیل", enabled: true, route: null, analysis_level: null },
        { domain: "research", title: "تیم پژوهش", enabled: false, route: "freepi:glm-5.3-flash", analysis_level: "HIGH" },
      ],
    },
    {
      unit_id: "unit-delivery",
      title: "واحد تحویل",
      enabled: false,
      teams: [{ domain: "coding", title: "تیم کدنویسی", enabled: false, route: null, analysis_level: null }],
    },
  ],
};

function controller(overrides: Partial<OrganizationController> = {}): OrganizationController {
  const base: OrganizationController = {
    organization,
    routes: ["freepi:particle", "freepi:glm-5.3-flash"],
    models: [],
    providers: [freepiProvider],
    modelLabels: freepiProvider.labels ?? {},
    routeSource: "mission",
    preferredRoute: "freepi:particle",
    loading: false,
    saving: false,
    error: null,
    reload: vi.fn(async () => undefined),
    setDefaultRoute: vi.fn(async () => undefined),
    setUnitEnabled: vi.fn(async () => undefined),
    setTeamEnabled: vi.fn(async () => undefined),
    setTeamSettings: vi.fn(async () => undefined),
  };
  return {
    ...base,
    ...overrides,
    models: overrides.models ?? base.models,
    routeSource: overrides.routeSource ?? base.routeSource,
    preferredRoute: overrides.preferredRoute ?? base.preferredRoute,
  };
}

afterEach(cleanup);

describe("ComposerModelMenu", () => {
  it("lists only connected models, by model name, and marks the current one", () => {
    const onSelect = vi.fn();
    render(<ComposerModelMenu open onClose={vi.fn()} routes={controller().routes} selected="freepi:particle" onSelect={onSelect} />);
    expect(screen.getByText("particle")).toBeTruthy();
    expect(screen.getByText("glm-5.3-flash")).toBeTruthy();
    expect(screen.queryByText(/freepi:/)).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: /particle/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: /glm-5\.3-flash/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("sends the picked route to the controller and closes", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<ComposerModelMenu open onClose={onClose} routes={controller().routes} selected="freepi:particle" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /glm-5\.3-flash/ }));
    expect(onSelect).toHaveBeenCalledWith("freepi:glm-5.3-flash");
    expect(onClose).toHaveBeenCalled();
  });

  it("says so when the deployment reports no connected model", () => {
    render(<ComposerModelMenu open onClose={vi.fn()} routes={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText(/هیچ مدلی متصل نیست/)).toBeTruthy();
    expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
  });

  it("shows the FreePi provider with exactly its three models under their labels", () => {
    render(
      <ComposerModelMenu
        open
        onClose={vi.fn()}
        routes={["freepi:particle", "freepi:deepseek-v4.1-flash", "freepi:glm-5.3-flash"]}
        selected="freepi:particle"
        onSelect={vi.fn()}
        providers={[freepiProvider]}
      />,
    );
    expect(screen.getByText("FreePi")).toBeTruthy();
    const group = screen.getByRole("group", { name: "FreePi" });
    const items = within(group).getAllByRole("menuitemradio");
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Particle-1"),
      expect.stringContaining("DeepSeek V4.1 Flash"),
      expect.stringContaining("GLM 5.3 Flash"),
    ]);
    expect(screen.queryByText(/freepi:/)).toBeNull();
    expect(within(group).getByRole("menuitemradio", { name: /Particle-1/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("sends the picked FreePi model by its exact route", () => {
    const onSelect = vi.fn();
    render(
      <ComposerModelMenu
        open
        onClose={vi.fn()}
        routes={["freepi:particle", "freepi:deepseek-v4.1-flash", "freepi:glm-5.3-flash"]}
        selected={null}
        onSelect={onSelect}
        providers={[freepiProvider]}
      />,
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: /DeepSeek V4\.1 Flash/ }));
    expect(onSelect).toHaveBeenCalledWith("freepi:deepseek-v4.1-flash");
  });

  it("keeps another provider's models out of the mission menu", () => {
    const groq: NeuromeshProvider = {
      id: "groq",
      name: "Groq",
      integration: "http",
      lifecycle: "ready",
      models: ["gpt-oss-120b"],
      models_known: true,
      available: true,
      labels: { "gpt-oss-120b": "GPT-OSS 120B" },
    };
    render(
      <ComposerModelMenu
        open
        onClose={vi.fn()}
        routes={["freepi:particle", "gpt-oss-120b"]}
        selected={null}
        onSelect={vi.fn()}
        providers={[freepiProvider, groq]}
      />,
    );
    const freepiGroup = screen.getByRole("group", { name: "FreePi" });
    expect(within(freepiGroup).queryByText("GPT-OSS 120B")).toBeNull();
    expect(screen.queryByText("GPT-OSS 120B")).toBeNull();
    expect(screen.queryByRole("group", { name: "Groq" })).toBeNull();
  });

  it("shows FreePi as disconnected and does not let its models be picked", () => {
    const offline: NeuromeshProvider = { ...freepiProvider, lifecycle: "unavailable", available: false };
    const onSelect = vi.fn();
    render(
      <ComposerModelMenu
        open
        onClose={vi.fn()}
        routes={["gpt-oss-120b"]}
        selected={null}
        onSelect={onSelect}
        providers={[offline]}
      />,
    );
    const freepiGroup = screen.getByRole("group", { name: "FreePi" });
    expect(within(freepiGroup).getByText(/FreePi متصل نیست/)).toBeTruthy();
    const particle = within(freepiGroup).getByRole("menuitemradio", { name: /Particle-1/ }) as HTMLButtonElement;
    expect(particle.disabled).toBe(true);
    fireEvent.click(particle);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ComposerUnitsMenu", () => {
  it("shows every unit and team with its stored state", () => {
    render(<ComposerUnitsMenu open onClose={vi.fn()} controller={controller()} />);
    expect(screen.getByText("واحد تحلیل")).toBeTruthy();
    expect(screen.getByText("واحد تحویل")).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(5);
    expect(screen.getByLabelText("فعال‌سازی تیم پژوهش").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByLabelText("فعال‌سازی واحد تحویل").getAttribute("aria-checked")).toBe("false");
  });

  it("writes a unit switch and a team switch through the controller", () => {
    const setUnitEnabled = vi.fn(async () => undefined);
    const setTeamEnabled = vi.fn(async () => undefined);
    render(<ComposerUnitsMenu open onClose={vi.fn()} controller={controller({ setUnitEnabled, setTeamEnabled })} />);
    fireEvent.click(screen.getByLabelText("فعال‌سازی واحد تحویل"));
    expect(setUnitEnabled).toHaveBeenCalledWith("unit-delivery", true);
    fireEvent.click(screen.getByLabelText("فعال‌سازی تیم تحلیل"));
    expect(setTeamEnabled).toHaveBeenCalledWith("analysis", false);
  });

  it("does not let a team be switched inside a unit that is off", () => {
    const setTeamEnabled = vi.fn(async () => undefined);
    render(<ComposerUnitsMenu open onClose={vi.fn()} controller={controller({ setTeamEnabled })} />);
    expect((screen.getByLabelText("فعال‌سازی تیم کدنویسی") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ComposerTeamSettingsMenu", () => {
  it("opens one team's panel at a time, next to its own row", () => {
    const setTeamSettings = vi.fn(async () => undefined);
    render(<ComposerTeamSettingsMenu open onClose={vi.fn()} controller={controller({ setTeamSettings })} />);
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("تنظیمات تیم تحلیل"));
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect((screen.getAllByRole("combobox")[0] as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByLabelText("تنظیمات تیم کدنویسی"));
    // One panel at a time: still two controls, and they show the second team's values.
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect(screen.getByLabelText("تنظیمات تیم تحلیل").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByLabelText("تنظیمات تیم کدنویسی").getAttribute("aria-expanded")).toBe("true");
    // Opening another team's panel never writes settings.
    expect(setTeamSettings).not.toHaveBeenCalled();
  });

  it("offers only connected models and writes the chosen one for that team", async () => {
    const setTeamSettings = vi.fn(async () => undefined);
    render(<ComposerTeamSettingsMenu open onClose={vi.fn()} controller={controller({ setTeamSettings })} />);
    fireEvent.click(screen.getByLabelText("تنظیمات تیم تحلیل"));
    const [modelSelect] = screen.getAllByRole("combobox");
    const values = Array.from((modelSelect as HTMLSelectElement).options).map((option) => option.value);
    expect(values).toEqual(["", "freepi:particle", "freepi:glm-5.3-flash"]);
    fireEvent.change(modelSelect!, { target: { value: "freepi:glm-5.3-flash" } });
    expect(setTeamSettings).toHaveBeenCalledWith("analysis", { route: "freepi:glm-5.3-flash" });
  });

  it("writes the chosen analysis level and shows the stored one", () => {
    const setTeamSettings = vi.fn(async () => undefined);
    render(<ComposerTeamSettingsMenu open onClose={vi.fn()} controller={controller({ setTeamSettings })} />);
    fireEvent.click(screen.getByLabelText("تنظیمات تیم پژوهش"));
    const [, levelSelect] = screen.getAllByRole("combobox");
    expect((levelSelect as HTMLSelectElement).value).toBe("HIGH");
    fireEvent.change(levelSelect!, { target: { value: "" } });
    expect(setTeamSettings).toHaveBeenCalledWith("research", { analysis_level: null });
  });

  it("shows a stored route that is no longer connected as unset, not as a choice", () => {
    const stale: NeuromeshOrganization = {
      ...organization,
      units: [
        {
          ...organization.units[0]!,
          teams: [{ ...organization.units[0]!.teams[0]!, route: "freepi:removed-model" }],
        },
      ],
    };
    render(<ComposerTeamSettingsMenu open onClose={vi.fn()} controller={controller({ organization: stale, routes: ["freepi:particle"] })} />);
    fireEvent.click(screen.getByLabelText("تنظیمات تیم تحلیل"));
    const [modelSelect] = screen.getAllByRole("combobox");
    expect((modelSelect as HTMLSelectElement).value).toBe("");
    expect(screen.getByText(/دیگر متصل نیست/)).toBeTruthy();
  });
});
