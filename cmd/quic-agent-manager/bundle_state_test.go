package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeRevisionManifest(t *testing.T, revision string) string {
	t.Helper()
	dir := t.TempDir()
	content := `{"agent_version":"` + expectedLocalAgentVersion + `","bundle_revision":"` + revision + `"}`
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// 同版本不同构建必须被标记：0.6.6 时期 agent 源码在版本号未 bump 的情况下
// 继续演进，旧构建 Agent 恒判"可更新=false"，GUI 永远提示已最新。
func TestApplyBundleUpdateStateFlagsSameVersionStaleBuild(t *testing.T) {
	s := &Server{bundleDir: writeRevisionManifest(t, "47da554ab800384036acf5dd549834b5")}
	agent := Agent{
		Version:        expectedLocalAgentVersion,
		BundleRevision: "cb8992c1ed307b7c8ddb8e8d9815b7b6",
	}
	s.applyBundleUpdateState(&agent)
	if !agent.BundleMismatch {
		t.Fatal("same version with a different bundle revision must be flagged")
	}
	if !agent.UpdateAvailable {
		t.Fatal("bundle mismatch must imply update_available")
	}
	if !strings.Contains(agent.BundleMismatchReason, "cb8992c1ed30") {
		t.Fatalf("reason must cite the agent revision: %q", agent.BundleMismatchReason)
	}
	if !strings.Contains(agent.BundleMismatchReason, "47da554ab800") {
		t.Fatalf("reason must cite the expected revision: %q", agent.BundleMismatchReason)
	}
}

func TestApplyBundleUpdateStateAcceptsMatchingRevision(t *testing.T) {
	revision := "47da554ab800384036acf5dd549834b5"
	s := &Server{bundleDir: writeRevisionManifest(t, revision)}
	agent := Agent{Version: expectedLocalAgentVersion, BundleRevision: revision}
	s.applyBundleUpdateState(&agent)
	if agent.BundleMismatch || agent.BundleMismatchReason != "" {
		t.Fatalf("matching revision must stay clean: %+v", agent)
	}
	if agent.UpdateAvailable {
		t.Fatal("current build with current version must not demand an update")
	}
}

func TestApplyBundleUpdateStateSkipsAgentsWithoutRevision(t *testing.T) {
	s := &Server{bundleDir: writeRevisionManifest(t, "47da554ab800384036acf5dd549834b5")}
	agent := Agent{Version: expectedLocalAgentVersion, BundleRevision: ""}
	s.applyBundleUpdateState(&agent)
	if agent.BundleMismatch {
		t.Fatal("an agent that never reported a revision must not be flagged as mismatched")
	}
}

func TestApplyBundleUpdateStateFlagsOldVersion(t *testing.T) {
	s := &Server{bundleDir: writeRevisionManifest(t, "47da554ab800384036acf5dd549834b5")}
	agent := Agent{Version: "0.0.1", BundleRevision: "47da554ab800384036acf5dd549834b5"}
	s.applyBundleUpdateState(&agent)
	if !agent.UpdateAvailable {
		t.Fatal("an older version must remain updateable")
	}
	if agent.BundleMismatch {
		t.Fatal("matching revision must not be flagged even when the version is old")
	}
}

// 修订闸门只针对同版本异构建；版本更低时由版本闸门单管，不叠加 mismatch 标签。
func TestApplyBundleUpdateStateKeepsRevisionGateScopedToEqualVersions(t *testing.T) {
	s := &Server{bundleDir: writeRevisionManifest(t, "new-build")}
	agent := Agent{Version: "0.6.6", BundleRevision: "old-build"}
	s.applyBundleUpdateState(&agent)
	if agent.BundleMismatch {
		t.Fatal("older versions must not carry the equal-version revision mismatch flag")
	}
	if !agent.UpdateAvailable {
		t.Fatal("older version must still be updateable")
	}
}
