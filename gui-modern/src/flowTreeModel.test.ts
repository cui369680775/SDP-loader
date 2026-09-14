import { describe, expect, it } from "vitest";
import type { RealBusinessFlowNode, RealBusinessFlowNodeKind } from "./types";
import { appendFlowNode, flowTreeData, nextFlowNodeID, relocateFlowNode } from "./flowTreeModel";

const labels = Object.fromEntries([
  ["sequence", "顺序执行"],
  ["action", "动作"],
  ["once", "仅执行一次"],
  ["loop", "循环"],
  ["random", "随机分支"],
  ["condition", "条件分支"],
  ["wait", "等待"],
  ["cleanup", "清理"]
].map(([kind, label]) => [kind, label])) as Record<RealBusinessFlowNodeKind, string>;

function action(id: string): RealBusinessFlowNode {
  return { id, name: id, kind: "action", enabled: true, scope: "user", action: { interface_id: id } };
}

describe("flow tree model", () => {
  it("appends actions inside a selected loop instead of beside it", () => {
    const root: RealBusinessFlowNode = { id: "root", name: "root", kind: "sequence", enabled: true, children: [{ id: "loop", name: "循环", kind: "loop", enabled: true, loop: { count: 1 }, children: [] }] };
    const withFirst = appendFlowNode(root, "loop", action("api-1"));
    const withSecond = appendFlowNode(withFirst, "api-1", action("api-2"));

    expect(withSecond.children).toHaveLength(1);
    expect(withSecond.children?.[0].children?.map((item) => item.id)).toEqual(["api-1", "api-2"]);
  });

  it("keeps actions in their random branch", () => {
    const root: RealBusinessFlowNode = {
      id: "root", name: "root", kind: "sequence", enabled: true,
      children: [{
        id: "random", name: "随机", kind: "random", enabled: true,
        branches: [{ id: "branch-a", weight: 100, children: [action("api-1")] }]
      }]
    };
    const next = appendFlowNode(root, "api-1", action("api-2"));

    expect(next.children?.[0].children).toBeUndefined();
    expect(next.children?.[0].branches?.[0].children.map((item) => item.id)).toEqual(["api-1", "api-2"]);
  });

  it("renders branch and scope containers instead of flattening them", () => {
    const root: RealBusinessFlowNode = {
      id: "root", name: "root", kind: "sequence", enabled: true, scope: "user",
      children: [{
        id: "random", name: "随机", kind: "random", enabled: true, scope: "client",
        branches: [{ id: "branch-a", weight: 60, children: [action("api-1")] }]
      }]
    };
    const tree = flowTreeData(root, labels);
    const random = tree[0].children?.[0];

    expect(tree[0].title).toContain("用户级");
    expect(random?.title).toContain("客户端级");
    expect(random?.children?.[0].title).toContain("权重 60%");
    expect(random?.children?.[0].children?.[0].key).toBe("api-1");
  });

  it("moves an action into a selected container", () => {
    const root: RealBusinessFlowNode = {
      id: "root", name: "root", kind: "sequence", enabled: true,
      children: [action("api-1"), { id: "loop", name: "循环", kind: "loop", enabled: true, loop: { count: 1 }, children: [] }]
    };
    const next = relocateFlowNode(root, "api-1", "loop", true);

    expect(next.children?.map((item) => item.id)).toEqual(["loop"]);
    expect(next.children?.[0].children?.map((item) => item.id)).toEqual(["api-1"]);
  });

  it("keeps rapid node creation ids unique within a tree", () => {
    const root: RealBusinessFlowNode = { id: "root", name: "root", kind: "sequence", enabled: true, children: [] };
    const firstID = nextFlowNodeID(root);
    const withFirst = { ...root, children: [{ ...action(firstID) }] };
    const secondID = nextFlowNodeID(withFirst);

    expect(secondID).not.toBe(firstID);
    expect(secondID.startsWith(`${firstID}-`) || secondID.startsWith("node-")).toBe(true);
  });
});
