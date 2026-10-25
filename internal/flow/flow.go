// Package flow defines the small, declarative control-flow model used by
// real-business scenarios. It intentionally has no transport or UI concerns.
package flow

import (
	"context"
	"fmt"
	"math/rand"
	"strings"
	"time"
)

type Kind string

const (
	KindSequence  Kind = "sequence"
	KindAction    Kind = "action"
	KindOnce      Kind = "once"
	KindLoop      Kind = "loop"
	KindRandom    Kind = "random"
	KindCondition Kind = "condition"
	KindWait      Kind = "wait"
	KindCleanup   Kind = "cleanup"
)

type Scope string

const (
	ScopeUser   Scope = "user"
	ScopeClient Scope = "client"
	ScopeJob    Scope = "job"
)

type Loop struct {
	Count         int    `json:"count,omitempty"`
	DurationSec   int    `json:"durationSec,omitempty"`
	StopWhen      string `json:"stopWhen,omitempty"`
	MaxIterations int    `json:"maxIterations,omitempty"`
}

type Branch struct {
	ID       string `json:"id"`
	Weight   int    `json:"weight"`
	Children []Node `json:"children"`
}

// Node carries the action object unchanged so existing action handlers retain
// ownership of action-specific fields such as retryPolicy and assetRef.
type Node struct {
	ID           string         `json:"id"`
	Name         string         `json:"name"`
	Kind         Kind           `json:"kind"`
	Enabled      bool           `json:"enabled"`
	Scope        Scope          `json:"scope,omitempty"`
	Action       map[string]any `json:"action,omitempty"`
	Loop         *Loop          `json:"loop,omitempty"`
	Children     []Node         `json:"children,omitempty"`
	Branches     []Branch       `json:"branches,omitempty"`
	ElseChildren []Node         `json:"elseChildren,omitempty"`
	Condition    string         `json:"condition,omitempty"`
	WaitSec      int            `json:"waitSec,omitempty"`
}

// FromScenario accepts both schema v2 flow and the legacy steps list.
func FromScenario(raw map[string]any) (Node, bool, error) {
	if raw == nil {
		return Node{}, false, fmt.Errorf("empty scenario")
	}
	if flowRaw, ok := raw["flow"].(map[string]any); ok && len(flowRaw) > 0 {
		node, err := nodeFromMap(flowRaw, "root")
		if err != nil {
			return Node{}, true, err
		}
		return node, true, Validate(node)
	}
	steps, ok := raw["steps"].([]any)
	if !ok {
		return Node{}, false, nil
	}
	children := make([]Node, 0, len(steps))
	for index, value := range steps {
		step, ok := value.(map[string]any)
		if !ok {
			return Node{}, true, fmt.Errorf("legacy step %d must be an object", index+1)
		}
		if enabled, exists := boolField(step, "enabled"); exists && !enabled {
			continue
		}
		children = append(children, Node{
			ID:      stringField(step, "id", fmt.Sprintf("legacy-step-%d", index+1)),
			Name:    stringField(step, "name", stringField(step, "action", fmt.Sprintf("步骤 %d", index+1))),
			Kind:    KindAction,
			Enabled: true,
			Scope:   ScopeUser,
			Action:  step,
		})
	}
	root := Node{ID: "legacy-root", Name: "旧版步骤", Kind: KindSequence, Enabled: true, Scope: ScopeUser, Children: children}
	return root, false, Validate(root)
}

func nodeFromMap(raw map[string]any, fallbackID string) (Node, error) {
	node := Node{
		ID:        stringField(raw, "id", fallbackID),
		Name:      stringField(raw, "name", fallbackID),
		Kind:      Kind(stringField(raw, "kind", string(KindAction))),
		Enabled:   true,
		Scope:     Scope(stringField(raw, "scope", string(ScopeUser))),
		Condition: stringField(raw, "condition", ""),
		WaitSec:   intField(raw, "waitSec"),
	}
	if enabled, exists := boolField(raw, "enabled"); exists {
		node.Enabled = enabled
	}
	if action, ok := raw["action"].(map[string]any); ok {
		node.Action = action
	}
	if loopRaw, ok := raw["loop"].(map[string]any); ok {
		node.Loop = &Loop{Count: intField(loopRaw, "count"), DurationSec: intField(loopRaw, "durationSec"), StopWhen: stringField(loopRaw, "stopWhen", ""), MaxIterations: intField(loopRaw, "maxIterations")}
	}
	for index, value := range anySlice(raw["children"]) {
		childRaw, ok := value.(map[string]any)
		if !ok {
			return Node{}, fmt.Errorf("node %q child %d must be an object", node.ID, index+1)
		}
		child, err := nodeFromMap(childRaw, fmt.Sprintf("%s-child-%d", node.ID, index+1))
		if err != nil {
			return Node{}, err
		}
		node.Children = append(node.Children, child)
	}
	for index, value := range anySlice(raw["elseChildren"]) {
		childRaw, ok := value.(map[string]any)
		if !ok {
			return Node{}, fmt.Errorf("node %q else child %d must be an object", node.ID, index+1)
		}
		child, err := nodeFromMap(childRaw, fmt.Sprintf("%s-else-%d", node.ID, index+1))
		if err != nil {
			return Node{}, err
		}
		node.ElseChildren = append(node.ElseChildren, child)
	}
	for index, value := range anySlice(raw["branches"]) {
		branchRaw, ok := value.(map[string]any)
		if !ok {
			return Node{}, fmt.Errorf("node %q branch %d must be an object", node.ID, index+1)
		}
		branch := Branch{ID: stringField(branchRaw, "id", fmt.Sprintf("%s-branch-%d", node.ID, index+1)), Weight: intField(branchRaw, "weight")}
		for childIndex, childValue := range anySlice(branchRaw["children"]) {
			childRaw, ok := childValue.(map[string]any)
			if !ok {
				return Node{}, fmt.Errorf("node %q branch %q child %d must be an object", node.ID, branch.ID, childIndex+1)
			}
			child, err := nodeFromMap(childRaw, fmt.Sprintf("%s-child-%d", branch.ID, childIndex+1))
			if err != nil {
				return Node{}, err
			}
			branch.Children = append(branch.Children, child)
		}
		node.Branches = append(node.Branches, branch)
	}
	return node, nil
}

func Validate(root Node) error {
	seen := map[string]struct{}{}
	var visit func(Node, bool) error
	visit = func(node Node, insideLoop bool) error {
		if strings.TrimSpace(node.ID) == "" {
			return fmt.Errorf("flow node id is required")
		}
		if _, exists := seen[node.ID]; exists {
			return fmt.Errorf("duplicate flow node id %q", node.ID)
		}
		seen[node.ID] = struct{}{}
		switch node.Kind {
		case KindSequence, KindOnce, KindLoop, KindRandom, KindCondition, KindWait, KindAction, KindCleanup:
		default:
			return fmt.Errorf("node %q has unsupported kind %q", node.ID, node.Kind)
		}
		if node.Scope != "" && node.Scope != ScopeUser && node.Scope != ScopeClient && node.Scope != ScopeJob {
			return fmt.Errorf("node %q has unsupported scope %q", node.ID, node.Scope)
		}
		if node.Scope == ScopeJob {
			return fmt.Errorf("node %q uses job scope, which is not supported in a virtual-user flow", node.ID)
		}
		if insideLoop && (node.Scope == ScopeClient || node.Scope == ScopeJob) {
			return fmt.Errorf("node %q with scope %q cannot be nested in a loop", node.ID, node.Scope)
		}
		if insideLoop && node.Kind == KindCleanup {
			return fmt.Errorf("cleanup node %q cannot be nested in a loop", node.ID)
		}
		if insideLoop && node.Kind == KindAction && isTaskLevelAction(node.Action) {
			return fmt.Errorf("task-level action node %q cannot be nested in a virtual-user loop", node.ID)
		}
		if node.Kind == KindAction && len(node.Action) == 0 {
			return fmt.Errorf("action node %q requires an action", node.ID)
		}
		if node.Kind == KindCondition && strings.TrimSpace(node.Condition) == "" {
			return fmt.Errorf("condition node %q requires a condition expression", node.ID)
		}
		if node.Kind == KindWait && node.WaitSec < 0 {
			return fmt.Errorf("wait node %q cannot have a negative waitSec", node.ID)
		}
		if node.Kind == KindLoop {
			if node.Loop == nil || (node.Loop.Count <= 0 && node.Loop.DurationSec <= 0 && strings.TrimSpace(node.Loop.StopWhen) == "") {
				return fmt.Errorf("loop node %q requires count, durationSec, or stopWhen", node.ID)
			}
			if node.Loop != nil && node.Loop.MaxIterations < 0 {
				return fmt.Errorf("loop node %q maxIterations cannot be negative", node.ID)
			}
		}
		if node.Kind == KindRandom {
			if len(node.Branches) == 0 {
				return fmt.Errorf("random node %q requires branches", node.ID)
			}
			total := 0
			for _, branch := range node.Branches {
				if branch.Weight <= 0 {
					return fmt.Errorf("random node %q branch %q weight must be positive", node.ID, branch.ID)
				}
				total += branch.Weight
				for _, child := range branch.Children {
					if err := visit(child, insideLoop); err != nil {
						return err
					}
				}
			}
			if total <= 0 {
				return fmt.Errorf("random node %q requires positive branch weight", node.ID)
			}
		}
		for _, child := range node.Children {
			if err := visit(child, insideLoop || node.Kind == KindLoop); err != nil {
				return err
			}
		}
		for _, child := range node.ElseChildren {
			if err := visit(child, insideLoop || node.Kind == KindLoop); err != nil {
				return err
			}
		}
		return nil
	}
	return visit(root, false)
}

func isTaskLevelAction(action map[string]any) bool {
	for _, key := range []string{"action", "type", "kind"} {
		value, _ := action[key].(string)
		if strings.Contains(strings.ToLower(value), "iperf") {
			return true
		}
	}
	return false
}

type ActionFunc func(context.Context, Node, int) error

// Event identifies the executed action in its enclosing flow. Branch is set
// for actions selected from a random node.
type Event struct {
	NodeID    string
	Path      string
	BranchID  string
	Iteration int
}

type Executor struct {
	Action    ActionFunc
	Now       func() time.Time
	Sleep     func(context.Context, time.Duration) error
	Stop      func() bool
	StopLoop  func(Loop) bool
	Condition func(string) (bool, error)
	OnAction  func(Event)
	Rand      *rand.Rand
	once      map[string]struct{}
}

// RestoreOnce seeds the executor with the once-keys already satisfied by a
// previous execution. A virtual user runs one scenario per iteration, but a
// "once" node means "once per user" (log in once, then keep refreshing the
// session), so the caller must carry this set across iterations. Without it a
// fresh Executor re-runs the login chain on every pass and the measured load
// becomes a login storm instead of steady-state online users.
func (e *Executor) RestoreOnce(seen map[string]struct{}) {
	if len(seen) == 0 {
		return
	}
	e.once = make(map[string]struct{}, len(seen))
	for key := range seen {
		e.once[key] = struct{}{}
	}
}

// OnceSet exposes the satisfied once-keys so the caller can persist them for
// the next iteration of the same virtual user.
func (e *Executor) OnceSet() map[string]struct{} {
	if len(e.once) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(e.once))
	for key := range e.once {
		seen[key] = struct{}{}
	}
	return seen
}

func (e *Executor) Execute(ctx context.Context, root Node) error {
	if err := Validate(root); err != nil {
		return err
	}
	if e.Action == nil {
		return fmt.Errorf("flow action handler is required")
	}
	if e.Now == nil {
		e.Now = time.Now
	}
	if e.Sleep == nil {
		e.Sleep = sleepContext
	}
	if e.Rand == nil {
		e.Rand = rand.New(rand.NewSource(time.Now().UnixNano()))
	}
	if e.once == nil {
		e.once = map[string]struct{}{}
	}
	return e.execute(ctx, root, 0, root.ID, "")
}

func (e *Executor) execute(ctx context.Context, node Node, iteration int, path, branchID string) error {
	if !node.Enabled {
		return nil
	}
	if e.Stop != nil && e.Stop() {
		return context.Canceled
	}
	switch node.Kind {
	case KindSequence, KindCleanup:
		for _, child := range node.Children {
			if err := e.execute(ctx, child, iteration, path+"/"+child.ID, branchID); err != nil {
				return err
			}
		}
		return nil
	case KindAction:
		if e.OnAction != nil {
			e.OnAction(Event{NodeID: node.ID, Path: path, BranchID: branchID, Iteration: iteration})
		}
		return e.Action(ctx, node, iteration)
	case KindWait:
		return e.Sleep(ctx, time.Duration(node.WaitSec)*time.Second)
	case KindOnce:
		key := string(node.Scope) + ":" + node.ID
		if _, exists := e.once[key]; exists {
			return nil
		}
		e.once[key] = struct{}{}
		for _, child := range node.Children {
			if err := e.execute(ctx, child, iteration, path+"/"+child.ID, branchID); err != nil {
				return err
			}
		}
		return nil
	case KindLoop:
		started := e.Now()
		for count := 0; ; count++ {
			if e.StopLoop != nil && e.StopLoop(*node.Loop) {
				return nil
			}
			if node.Loop.Count > 0 && count >= node.Loop.Count {
				return nil
			}
			if node.Loop.MaxIterations > 0 && count >= node.Loop.MaxIterations {
				return nil
			}
			if node.Loop.DurationSec > 0 && e.Now().Sub(started) >= time.Duration(node.Loop.DurationSec)*time.Second {
				return nil
			}
			if e.Stop != nil && e.Stop() {
				return context.Canceled
			}
			for _, child := range node.Children {
				if err := e.execute(ctx, child, count+1, path+"/"+child.ID, branchID); err != nil {
					return err
				}
			}
		}
	case KindRandom:
		total := 0
		for _, branch := range node.Branches {
			total += branch.Weight
		}
		selected := e.Rand.Intn(total)
		for _, branch := range node.Branches {
			selected -= branch.Weight
			if selected >= 0 {
				continue
			}
			for _, child := range branch.Children {
				if err := e.execute(ctx, child, iteration, path+"/"+branch.ID+"/"+child.ID, branch.ID); err != nil {
					return err
				}
			}
			return nil
		}
	case KindCondition:
		if e.Condition == nil {
			return fmt.Errorf("condition evaluator is required for node %q", node.ID)
		}
		matched, err := e.Condition(node.Condition)
		if err != nil {
			return fmt.Errorf("condition node %q: %w", node.ID, err)
		}
		children := node.ElseChildren
		if matched {
			children = node.Children
		}
		for _, child := range children {
			if err := e.execute(ctx, child, iteration, path+"/"+child.ID, branchID); err != nil {
				return err
			}
		}
		return nil
	}
	return nil
}

func sleepContext(ctx context.Context, duration time.Duration) error {
	if duration <= 0 {
		return nil
	}
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func anySlice(value any) []any {
	if values, ok := value.([]any); ok {
		return values
	}
	return nil
}

func stringField(raw map[string]any, key, fallback string) string {
	if value, ok := raw[key].(string); ok && strings.TrimSpace(value) != "" {
		return value
	}
	return fallback
}

func intField(raw map[string]any, key string) int {
	switch value := raw[key].(type) {
	case int:
		return value
	case int64:
		return int(value)
	case float64:
		return int(value)
	}
	return 0
}

func boolField(raw map[string]any, key string) (bool, bool) {
	value, exists := raw[key]
	if !exists {
		return false, false
	}
	boolValue, ok := value.(bool)
	return boolValue, ok
}
