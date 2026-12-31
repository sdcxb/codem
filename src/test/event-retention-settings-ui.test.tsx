import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setStoragePort } from "../core/storage/port";
import { createFakeStoragePort } from "./fake-storage-port";
import { LayeredSettingsPanel } from "../components/LayeredSettingsPanel";
import { SettingsPanel } from "../components/SettingsPanel";
import { readEventRetentionConfig, setEventRetentionConfig } from "../core/storage/event-archive";
import * as settingsStorage from "../core/storage/settings";

vi.mock("../core/i18n/lang", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/i18n/lang")>()),
  useLang: () => "en",
}));
vi.mock("../core/store", () => ({
  useProjectStore: () => ({ currentProject: { id: "p", path: "C:/actual/project" } }),
}));

describe("event retention settings UI", () => {
  beforeEach(async () => {
    const port = createFakeStoragePort();
    await port.config.warmup();
    setStoragePort(port);
    setEventRetentionConfig({ enabled: true, days: 90 });
  });
  afterEach(() => {
    setStoragePort(null);
    vi.restoreAllMocks();
  });

  it("Layered settings shows the actual project path", () => {
    render(<LayeredSettingsPanel />);
    expect(document.querySelector(".layered-path")?.textContent).toBe("C:/actual/project");
  });

  it("Advanced settings exposes enabled and days and saves through the archive API", async () => {
    render(<SettingsPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("button", { name: "Event archive" }));
    expect(screen.getByLabelText("Archive old session events")).toBeTruthy();
    const days = screen.getByLabelText("Keep events for days") as HTMLInputElement;
    fireEvent.change(days, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event retention" }));
    await waitFor(() => {
      expect(readEventRetentionConfig()).toMatchObject({ enabled: true, days: 45 });
      expect(screen.getByRole("status").textContent).toBe("Saved");
    });
  });

  it("未确认的设置写入显示错误，不能报已保存", async () => {
    vi.spyOn(settingsStorage, "flushSettingsWrites").mockResolvedValue({
      accepted: true, portFailures: 0, areas: [], pending: 1, newFailures: 0, newAreas: [], settled: false,
    });
    render(<SettingsPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("button", { name: "Event archive" }));
    fireEvent.click(screen.getByRole("button", { name: "Save event retention" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("写入等待时禁用控件与重复保存，且不回读覆盖当前输入", async () => {
    let release!: (value: any) => void;
    vi.spyOn(settingsStorage, "flushSettingsWrites").mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<SettingsPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("button", { name: "Event archive" }));
    const days = screen.getByLabelText("Keep events for days") as HTMLInputElement;
    fireEvent.change(days, { target: { value: "45" } });
    const save = screen.getByRole("button", { name: "Save event retention" });
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    expect(days).toBeDisabled();
    release({ accepted: true, portFailures: 0, areas: [], pending: 0, newFailures: 0, newAreas: [], settled: true });
    await waitFor(() => expect(save).not.toBeDisabled());
    expect(days.value).toBe("45");
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });
});
