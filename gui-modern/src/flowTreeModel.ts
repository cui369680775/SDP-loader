import type { RealBusinessFlowNode, RealBusinessFlowNodeKind, RealBusinessFlowScope } from "./types";

export const FLOW_CONTAINER_KINDS = new Set<RealBusinessFlowNodeKind>([
  "sequence",
  "once",
  "loop",
  "random",
  "condition",
  "cleanup"
]);

export const FLOW_SCOPE_LABELS: Record<RealBusinessFlowScope, string> = {
  user: "用户级",
  client: "客户端级",
  job: "任务级"
};

export const FLOW_SCOPE_OPTIONS = Object.entries(FLOW_SCOPE_LABELS).map(([value, label]) => ({ value, label }));

export interface FlowTreeDataNode {
  key: string;
  title: string;
  children?: FlowTreeDataNode[];
  selectable?: boolean;
}

const BRANCH_KEY_SEPARATOR = "::branch::";
const ELSE_KEY_SUFFIX = "::else";

export function flowBranchKey(nodeID: string, branchID: string): string {
  return `${nodeID}${BRANCH_KEY_SEPARATOR}${branchID}`;
}

export function flowElseKey(nodeID: string): string {
  return `${nodeID}${ELSE_KEY_SUFFIX}`;
}

function flowScopeLabel(scope?: RealBusinessFlowScope): string {
  return FLOW_SCOPE_LABELS[scope || "user"] || scope || FLOW_SCOPE_LABELS.user;
}

export function flowTreeData(
  node: RealBusinessFlowNode | undefined,
  kindLabels: Record<RealBusinessFlowNodeKind, string>
): FlowTreeDataNode[] {
  if (!node) return [];
  const children: FlowTreeDataNode[] = [
    ...(node.children || []).flatMap((child) => flowTreeData(child, kindLabels)),
    ...(node.branches || []).map((branch) => ({
      key: flowBranchKey(node.id, branch.id),
      title: `分支 ${branch.id}（权重 ${branch.weight}%）`,
      selectable: false,
      children: branch.children.length ? branch.children.flatMap((child) => flowTreeData(child, kindLabels)) : undefined
    })),
    ...(node.elseChildren?.length ? [{
      key: flowElseKey(node.id),
      title: "否则分支",
      selectable: false,
      children: node.elseChildren.flatMap((child) => flowTreeData(child, kindLabels))
    }] : [])
  ];
  return [{
    key: node.id,
    title: `${node.name || node.id}（${kindLabels[node.kind] || node.kind}，${flowScopeLabel(node.scope)}）`,
    children: children.length ? children : undefined
  }];
}

export function findFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children || []) {
    const found = findFlowNode(child, id);
    if (found) return found;
  }
  for (const child of root.elseChildren || []) {
    const found = findFlowNode(child, id);
    if (found) return found;
  }
  for (const branch of root.branches || []) {
    for (const child of branch.children) {
      const found = findFlowNode(child, id);
      if (found) return found;
    }
  }
  return undefined;
}

export function updateFlowNode(
  root: RealBusinessFlowNode,
  id: string,
  update: (node: RealBusinessFlowNode) => RealBusinessFlowNode
): RealBusinessFlowNode {
  if (root.id === id) return update(root);
  return {
    ...root,
    children: root.children?.map((child) => updateFlowNode(child, id, update)),
    elseChildren: root.elseChildren?.map((child) => updateFlowNode(child, id, update)),
    branches: root.branches?.map((branch) => ({
      ...branch,
      children: branch.children.map((child) => updateFlowNode(child, id, update))
    }))
  };
}

function hasFlowNode(root: RealBusinessFlowNode, id: string): boolean {
  return Boolean(findFlowNode(root, id));
}

/** Generate a node id that is unique within the current flow tree. */
export function nextFlowNodeID(root: RealBusinessFlowNode, prefix = "node"): string {
  const base = `${prefix}-${Date.now()}`;
  let candidate = base;
  let suffix = 2;
  while (hasFlowNode(root, candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function removeFlowNode(root: RealBusinessFlowNode, id: string): RealBusinessFlowNode {
  return {
    ...root,
    children: root.children?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    elseChildren: root.elseChildren?.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id)),
    branches: root.branches?.map((branch) => ({
      ...branch,
      children: branch.children.filter((child) => child.id !== id).map((child) => removeFlowNode(child, id))
    }))
  };
}

function appendToContainer(node: RealBusinessFlowNode, child: RealBusinessFlowNode): RealBusinessFlowNode {
  if (node.kind === "random") {
    const branches = node.branches?.length
      ? node.branches.map((branch, index) => index === 0 ? { ...branch, children: [...branch.children, child] } : branch)
      : [{ id: `${node.id}-branch-1`, weight: 100, children: [child] }];
    return { ...node, branches };
  }
  return { ...node, children: [...(node.children || []), child] };
}

function branchTarget(key: string): { nodeID: string; branchID: string } | undefined {
  const index = key.indexOf(BRANCH_KEY_SEPARATOR);
  if (index < 0) return undefined;
  return { nodeID: key.slice(0, index), branchID: key.slice(index + BRANCH_KEY_SEPARATOR.length) };
}

function insertIntoList(
  children: RealBusinessFlowNode[] | undefined,
  targetID: string,
  source: RealBusinessFlowNode,
  asChild: boolean,
  after: boolean
): { children: RealBusinessFlowNode[] | undefined; found: boolean } {
  if (!children) return { children, found: false };
  const directIndex = children.findIndex((child) => child.id === targetID);
  if (directIndex >= 0) {
    const next = [...children];
    if (asChild && FLOW_CONTAINER_KINDS.has(next[directIndex].kind)) {
      next[directIndex] = appendToContainer(next[directIndex], source);
    } else {
      next.splice(directIndex + (after ? 1 : 0), 0, source);
    }
    return { children: next, found: true };
  }
  for (let index = 0; index < children.length; index += 1) {
    if (!hasFlowNode(children[index], targetID)) continue;
    const result = insertIntoNode(children[index], targetID, source, asChild, after);
    const next = [...children];
    next[index] = result.node;
    return { children: next, found: result.found };
  }
  return { children, found: false };
}

function insertIntoNode(
  node: RealBusinessFlowNode,
  targetID: string,
  source: RealBusinessFlowNode,
  asChild: boolean,
  after: boolean
): { node: RealBusinessFlowNode; found: boolean } {
  const childResult = insertIntoList(node.children, targetID, source, asChild, after);
  if (childResult.found) return { node: { ...node, children: childResult.children }, found: true };
  const elseResult = insertIntoList(node.elseChildren, targetID, source, asChild, after);
  if (elseResult.found) return { node: { ...node, elseChildren: elseResult.children }, found: true };
  if (node.branches) {
    for (let index = 0; index < node.branches.length; index += 1) {
      const branch = node.branches[index];
      const result = insertIntoList(branch.children, targetID, source, asChild, after);
      if (result.found) {
        const branches = [...node.branches];
        branches[index] = { ...branch, children: result.children || [] };
        return { node: { ...node, branches }, found: true };
      }
    }
  }
  return { node, found: false };
}

export function appendFlowNode(
  root: RealBusinessFlowNode,
  selectedID: string | undefined,
  child: RealBusinessFlowNode
): RealBusinessFlowNode {
  if (!selectedID || selectedID === root.id) return appendToContainer(root, child);
  const result = insertIntoNode(root, selectedID, child, true, true);
  return result.found ? result.node : appendToContainer(root, child);
}

function insertIntoBranch(root: RealBusinessFlowNode, target: { nodeID: string; branchID: string }, source: RealBusinessFlowNode): { node: RealBusinessFlowNode; found: boolean } {
  if (root.id === target.nodeID) {
    const branches = (root.branches || []).map((branch) => branch.id === target.branchID ? { ...branch, children: [...branch.children, source] } : branch);
    return { node: { ...root, branches }, found: branches.some((branch) => branch.id === target.branchID) };
  }
	for (let index = 0; index < (root.children || []).length; index += 1) {
		const result = insertIntoBranch(root.children![index], target, source);
		if (result.found) {
			const children = [...root.children!];
			children[index] = result.node;
			return { node: { ...root, children }, found: true };
		}
	}
	for (let index = 0; index < (root.elseChildren || []).length; index += 1) {
		const result = insertIntoBranch(root.elseChildren![index], target, source);
		if (result.found) {
			const elseChildren = [...root.elseChildren!];
			elseChildren[index] = result.node;
			return { node: { ...root, elseChildren }, found: true };
		}
	}
	for (let index = 0; index < (root.branches || []).length; index += 1) {
		for (let childIndex = 0; childIndex < root.branches![index].children.length; childIndex += 1) {
			const result = insertIntoBranch(root.branches![index].children[childIndex], target, source);
			if (result.found) {
				const branches = [...root.branches!];
				const children = [...branches[index].children];
				children[childIndex] = result.node;
				branches[index] = { ...branches[index], children };
				return { node: { ...root, branches }, found: true };
			}
		}
	}
	return { node: root, found: false };
}

function insertIntoElse(root: RealBusinessFlowNode, ownerID: string, source: RealBusinessFlowNode): { node: RealBusinessFlowNode; found: boolean } {
	if (root.id === ownerID) return { node: { ...root, elseChildren: [...(root.elseChildren || []), source] }, found: true };
	for (let index = 0; index < (root.children || []).length; index += 1) {
		const result = insertIntoElse(root.children![index], ownerID, source);
		if (result.found) {
			const children = [...root.children!];
			children[index] = result.node;
			return { node: { ...root, children }, found: true };
		}
	}
	for (let index = 0; index < (root.elseChildren || []).length; index += 1) {
		const result = insertIntoElse(root.elseChildren![index], ownerID, source);
		if (result.found) {
			const elseChildren = [...root.elseChildren!];
			elseChildren[index] = result.node;
			return { node: { ...root, elseChildren }, found: true };
		}
	}
	for (let index = 0; index < (root.branches || []).length; index += 1) {
		for (let childIndex = 0; childIndex < root.branches![index].children.length; childIndex += 1) {
			const result = insertIntoElse(root.branches![index].children[childIndex], ownerID, source);
			if (result.found) {
				const branches = [...root.branches!];
				const children = [...branches[index].children];
				children[childIndex] = result.node;
				branches[index] = { ...branches[index], children };
				return { node: { ...root, branches }, found: true };
			}
		}
	}
	return { node: root, found: false };
}

export function relocateFlowNode(
  root: RealBusinessFlowNode,
  sourceID: string,
  targetID: string,
  asChild: boolean,
  after = false
): RealBusinessFlowNode {
  if (sourceID === root.id || sourceID === targetID) return root;
  const source = findFlowNode(root, sourceID);
  if (!source) return root;
  const branch = branchTarget(targetID);
  const targetIDForCycleCheck = branch?.nodeID || (targetID.endsWith(ELSE_KEY_SUFFIX) ? targetID.slice(0, -ELSE_KEY_SUFFIX.length) : targetID);
  if (findFlowNode(source, targetIDForCycleCheck)) return root;
	const withoutSource = removeFlowNode(root, sourceID);
	if (branch) {
		const result = insertIntoBranch(withoutSource, branch, source);
		return result.found ? result.node : root;
	}
	if (targetID.endsWith(ELSE_KEY_SUFFIX)) {
		const ownerID = targetID.slice(0, -ELSE_KEY_SUFFIX.length);
		const result = insertIntoElse(withoutSource, ownerID, source);
		if (result.found) return result.node;
		return root;
	}
  const result = insertIntoNode(withoutSource, targetID, source, asChild, after);
	return result.found ? result.node : root;
}

export function moveFlowNode(root: RealBusinessFlowNode, id: string, offset: number): RealBusinessFlowNode {
  const reorder = (children: RealBusinessFlowNode[] | undefined): RealBusinessFlowNode[] | undefined => {
    if (!children) return children;
    const index = children.findIndex((child) => child.id === id);
    if (index >= 0 && index + offset >= 0 && index + offset < children.length) {
      const next = [...children];
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      return next;
    }
    return children.map((child) => moveFlowNode(child, id, offset));
  };
  return {
    ...root,
    children: reorder(root.children),
    elseChildren: reorder(root.elseChildren),
    branches: root.branches?.map((branch) => ({ ...branch, children: reorder(branch.children) || [] }))
  };
}
