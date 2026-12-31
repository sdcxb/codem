/**
 * 测试 6：项目删除不依赖 localStorage
 *
 * 改动影响：
 *   - App.tsx 删除项目时删除了 localStorage.setItem("mimo-projects", ...) 调用
 *   - ProjectManager.tsx 删除了 localStorage 读写 mimo-projects 的所有调用
 *   - 项目数据完全由 SQLite projects 表管理
 *   - 如果有误，删除项目后侧边栏仍显示已删除项目，或项目列表不一致
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import * as ProjectStorage from "../core/storage/project";
import * as SessionStorage from "../core/storage/session";
import { useProjectStore } from "../core/store";
import { registerSessionAbort, unregisterSessionAbort } from "../core/session-abort-registry";
import { isSessionDeleted, clearSessionDeleted } from "../core/storage/session-tombstones";
import { setStoragePort } from "../core/storage/port";

describe("项目删除不依赖 localStorage", () => {
  it("CASCADE-1: 删除前中止含隐藏会话的全部任务，清掉当前选择并保留其它项目", () => {
    const p = { id: "cascade", name: "cascade", path: "", createdAt: 1, lastAccessedAt: 1 };
    const a = { id: "cascade-a", projectId: p.id, title: "A", createdAt: 1, lastMessageAt: 1, messageCount: 0 };
    const child = { ...a, id: "cascade-internal", title: "子智能体 worker", isInternal: true };
    const b = { ...a, id: "other-s", projectId: "other" };
    ProjectStorage.createProject(p);
    SessionStorage.createSession(a);
    SessionStorage.createSession(child);
    const ids = [a.id, child.id, b.id];
    const controllers = ids.map((id) => {
      const c = new AbortController();
      registerSessionAbort(id, c);
      return c;
    });
    const prior = useProjectStore.getState();
    useProjectStore.setState({ projects: [p], currentProject: p, sessions: [a, child, b], currentSession: a });
    const events: string[] = [];
    controllers.forEach((c, i) => c.signal.addEventListener("abort", () => events.push(ids[i])));
    const projectDelete = vi.spyOn(ProjectStorage, "deleteProject").mockImplementation(() => { events.push("project"); });
    const sessionDelete = vi.spyOn(SessionStorage, "deleteSession").mockImplementation(() => {});
    try {
      prior.deleteProject(p.id);
      expect(events).toEqual([a.id, child.id, "project"]);
      expect(sessionDelete.mock.calls.map(([id]) => id)).toEqual([a.id, child.id]);
      expect(ids.map(isSessionDeleted)).toEqual([true, true, false]);
      expect(useProjectStore.getState()).toMatchObject({ currentProject: null, currentSession: null, sessions: [b] });
    } finally {
      ids.forEach((id) => { unregisterSessionAbort(id); clearSessionDeleted(id); });
      sessionDelete.mockRestore();
      projectDelete.mockRestore();
      useProjectStore.setState(prior);
    }
  });

  it("CASCADE-2: 会话清单读不到时不能把项目当空项目删除", () => {
    setStoragePort(null);
    const del = vi.spyOn(ProjectStorage, "deleteProject").mockImplementation(() => {});
    try {
      useProjectStore.getState().deleteProject("unreadable");
      expect(del).not.toHaveBeenCalled();
    } finally { del.mockRestore(); }
  });

  beforeEach(async () => {
    localStorage.clear();
  });

  it("创建项目后能从 SQLite 读取", () => {
    ProjectStorage.createProject({
      id: "proj-1",
      name: "Test Project",
      path: "D:\\test",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    const projects = ProjectStorage.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe("Test Project");
  });

  it("删除项目后 SQLite 中不再存在", () => {
    ProjectStorage.createProject({
      id: "proj-1",
      name: "Test Project",
      path: "D:\\test",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    ProjectStorage.deleteProject("proj-1");

    const projects = ProjectStorage.listProjects();
    expect(projects).toHaveLength(0);
  });

  it("删除项目不触发 localStorage.setItem", () => {
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    ProjectStorage.createProject({
      id: "proj-1",
      name: "Test Project",
      path: "D:\\test",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    ProjectStorage.deleteProject("proj-1");

    // 验证 localStorage.setItem 没有被调用
    expect(setItemSpy).not.toHaveBeenCalled();
    setItemSpy.mockRestore();
  });

  it("删除项目不影响其他项目", () => {
    ProjectStorage.createProject({
      id: "proj-1",
      name: "Project A",
      path: "D:\\a",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    ProjectStorage.createProject({
      id: "proj-2",
      name: "Project B",
      path: "D:\\b",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    ProjectStorage.deleteProject("proj-1");

    const projects = ProjectStorage.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].id).toBe("proj-2");
    expect(projects[0].name).toBe("Project B");
  });

  it("项目列表完全从 SQLite 读取，不依赖 localStorage", () => {
    // 不在 localStorage 中写入任何内容
    ProjectStorage.createProject({
      id: "proj-1",
      name: "SQLite Project",
      path: "D:\\sqlite",
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    });

    // localStorage 中没有 mimo-projects
    expect(localStorage.getItem("mimo-projects")).toBeNull();
    expect(localStorage.getItem("codem-projects")).toBeNull();

    // 但能从 SQLite 读取
    const projects = ProjectStorage.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe("SQLite Project");
  });
});
