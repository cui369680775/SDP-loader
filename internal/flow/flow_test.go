package flow

import (
	"context"
	"math/rand"
	"testing"
)

func TestFromScenarioMigratesLegacySteps(t *testing.T) {
	root, modern, err := FromScenario(map[string]any{"steps": []any{
		map[string]any{"id": "login", "action": "login", "enabled": true},
		map[string]any{"id": "disabled", "action": "logout", "enabled": false},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if modern || root.Kind != KindSequence || len(root.Children) != 1 || root.Children[0].Action["action"] != "login" {
		t.Fatalf("unexpected legacy migration: %+v modern=%v", root, modern)
	}
}

func TestValidateRejectsClientNodeInsideLoop(t *testing.T) {
	err := Validate(Node{ID: "root", Kind: KindLoop, Enabled: true, Loop: &Loop{Count: 1}, Children: []Node{{ID: "client", Kind: KindAction, Enabled: true, Scope: ScopeClient, Action: map[string]any{"action": "create_client"}}}})
	if err == nil {
		t.Fatal("expected scope validation error")
	}
}

func TestValidateRejectsUnsupportedJobScope(t *testing.T) {
	err := Validate(Node{ID: "root", Kind: KindAction, Enabled: true, Scope: ScopeJob, Action: map[string]any{"action": "iperf3"}})
	if err == nil {
		t.Fatal("expected job scope validation error")
	}
}

func TestValidateRejectsIperfInsideVirtualUserLoop(t *testing.T) {
	err := Validate(Node{ID: "root", Kind: KindLoop, Enabled: true, Loop: &Loop{Count: 1}, Children: []Node{{ID: "iperf", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "iperf3"}}}})
	if err == nil {
		t.Fatal("expected task-level action validation error")
	}
}

func TestExecutorSupportsOnceLoopAndRandom(t *testing.T) {
	calls := map[string]int{}
	executor := &Executor{
		Rand: rand.New(rand.NewSource(1)),
		Action: func(_ context.Context, node Node, _ int) error {
			calls[node.ID]++
			return nil
		},
	}
	root := Node{ID: "root", Kind: KindSequence, Enabled: true, Children: []Node{
		{ID: "once", Kind: KindOnce, Enabled: true, Children: []Node{{ID: "init", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "login"}}}},
		{ID: "loop", Kind: KindLoop, Enabled: true, Loop: &Loop{Count: 3}, Children: []Node{{ID: "body", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "business_access"}}}},
		{ID: "random", Kind: KindRandom, Enabled: true, Branches: []Branch{{ID: "a", Weight: 1, Children: []Node{{ID: "a-action", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "a"}}}}, {ID: "b", Weight: 1, Children: []Node{{ID: "b-action", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "b"}}}}}},
	}}
	if err := executor.Execute(context.Background(), root); err != nil {
		t.Fatal(err)
	}
	if calls["init"] != 1 || calls["body"] != 3 || calls["a-action"]+calls["b-action"] != 1 {
		t.Fatalf("unexpected calls: %+v", calls)
	}
}

func TestExecutorSupportsConditionElseBranch(t *testing.T) {
	calls := []string{}
	executor := &Executor{
		Condition: func(expression string) (bool, error) { return expression == "authenticated", nil },
		Action: func(_ context.Context, node Node, _ int) error {
			calls = append(calls, node.ID)
			return nil
		},
	}
	root := Node{ID: "root", Kind: KindCondition, Enabled: true, Condition: "authenticated",
		Children:     []Node{{ID: "yes", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "yes"}}},
		ElseChildren: []Node{{ID: "no", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "no"}}},
	}
	if err := executor.Execute(context.Background(), root); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 1 || calls[0] != "yes" {
		t.Fatalf("condition calls = %v", calls)
	}
}

func TestExecutorReportsNestedRandomBranchPath(t *testing.T) {
	var event Event
	executor := &Executor{Rand: rand.New(rand.NewSource(1)), Action: func(context.Context, Node, int) error { return nil }, OnAction: func(value Event) { event = value }}
	root := Node{ID: "root", Kind: KindSequence, Enabled: true, Children: []Node{{ID: "choose", Kind: KindRandom, Enabled: true, Branches: []Branch{{ID: "chosen", Weight: 1, Children: []Node{{ID: "request", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "request"}}}}}}}}
	if err := executor.Execute(context.Background(), root); err != nil {
		t.Fatal(err)
	}
	if event.Path != "root/choose/chosen/request" || event.BranchID != "chosen" {
		t.Fatalf("event = %+v", event)
	}
}
// A virtual user executes its scenario once per iteration, but a "once" node
// means "once per user": log in once, then keep the session alive. Without
// RestoreOnce/OnceSet the executor forgets its once-set between iterations and
// re-runs the whole login chain every pass, turning an online-user test into a
// login storm. This pins the carry-over contract.
func TestExecutorOnceSetSurvivesAcrossIterations(t *testing.T) {
	root := Node{ID: "root", Kind: KindSequence, Enabled: true, Children: []Node{
		{ID: "login", Kind: KindOnce, Enabled: true, Scope: ScopeUser, Children: []Node{
			{ID: "authInfo", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "authInfo"}},
		}},
		{ID: "refresh", Kind: KindAction, Enabled: true, Action: map[string]any{"action": "refreshToken"}},
	}}
	calls := map[string]int{}
	var seen map[string]struct{}
	for iteration := 0; iteration < 5; iteration++ {
		executor := &Executor{Action: func(_ context.Context, node Node, _ int) error {
			calls[node.ID]++
			return nil
		}}
		executor.RestoreOnce(seen)
		if err := executor.Execute(context.Background(), root); err != nil {
			t.Fatal(err)
		}
		seen = executor.OnceSet()
	}
	if calls["authInfo"] != 1 {
		t.Fatalf("login chain ran %d times across 5 iterations, want 1", calls["authInfo"])
	}
	if calls["refresh"] != 5 {
		t.Fatalf("refresh ran %d times, want 5", calls["refresh"])
	}
}
