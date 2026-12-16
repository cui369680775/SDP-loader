package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/tls"
	"encoding/base64"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	AdminBaseURL        string   `json:"admin_base_url"`
	AuthMode            string   `json:"auth_mode"`
	AdminUsername       string   `json:"admin_username"`
	AdminPassword       string   `json:"admin_password"`
	OAuthBasic          string   `json:"oauth_basic"`
	LoginRandomStr      string   `json:"login_random_str"`
	LoginCode           string   `json:"login_code"`
	CaptchaToken        string   `json:"captcha_token"`
	AccessToken         string   `json:"access_token"`
	Cookie              string   `json:"cookie"`
	InsecureTLS         bool     `json:"insecure_tls"`
	CleanupBeforeCreate bool     `json:"cleanup_before_create"`
	CleanupOnly         bool     `json:"cleanup_only"`
	CleanupDevices      bool     `json:"cleanup_devices"`
	CleanupDeviceFPs    []string `json:"cleanup_device_fps"`
	CreateUserGroup     bool     `json:"create_user_group"`
	UserGroupNamePrefix string   `json:"user_group_name_prefix"`
	DeptID              string   `json:"dept_id"`
	UserGroupID         string   `json:"user_group_id"`
	UserCount           int      `json:"user_count"`
	UsernamePrefix      string   `json:"username_prefix"`
	UserPassword        string   `json:"user_password"`
	AppCount            int      `json:"app_count"`
	AppNamePrefix       string   `json:"app_name_prefix"`
	AppTypes            []string `json:"app_types"`
	TargetIP            string   `json:"target_ip"`
	TargetDomain        string   `json:"target_domain"`
	TargetPortStart     int      `json:"target_port_start"`
	TargetPortEnd       int      `json:"target_port_end"`
	AppCenterID         string   `json:"app_center_id"`
	AppLabelID          string   `json:"app_label_id"`
	GatewayVIP          string   `json:"gateway_vip"`
	AppAccountUsername  string   `json:"app_account_username"`
	AppAccountPassword  string   `json:"app_account_password"`
	BindAppAccount      bool     `json:"bind_app_account"`
	AuthorizeApps       bool     `json:"authorize_apps"`
	CreateToolApps      bool     `json:"create_tool_apps"`
	ToolTargetIP        string   `json:"tool_target_ip"`
	ToolTargetIPMock    string   `json:"tool_target_ip_mock"`
	IperfAppPort        int      `json:"iperf_app_port"`
	MockAppPort         int      `json:"mock_app_port"`
	AuthValidStart      string   `json:"auth_valid_start"`
	AuthValidEnd        string   `json:"auth_valid_end"`
}

type Summary struct {
	StartedAt   time.Time     `json:"started_at"`
	FinishedAt  time.Time     `json:"finished_at"`
	Success     bool          `json:"success"`
	Config      Config        `json:"config"`
	OutputFiles []string      `json:"output_files"`
	UserGroup   SeedUserGroup `json:"user_group,omitempty"`
	Users       []SeedUser    `json:"users"`
	Apps        []SeedApp     `json:"apps"`
	Bindings    []SeedBinding `json:"bindings"`
	Auths       []SeedAuth    `json:"authorizations"`
	Skipped     []SeedSkip    `json:"skipped,omitempty"`
	Errors      []string      `json:"errors"`
}

// SeedSkip 记录因「此前已创建 / 已存在 / 重复」而跳过（复用了现有资产）的条目，
// 与 Errors 中的真实失败分开统计，便于重复执行时判断实际缺口。
type SeedSkip struct {
	Stage  string `json:"stage"`
	Name   string `json:"name"`
	ID     string `json:"id,omitempty"`
	Reason string `json:"reason,omitempty"`
}

type SeedUserGroup struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Desc string `json:"desc,omitempty"`
}

type SeedUser struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Nickname string `json:"nickname"`
	Email    string `json:"email"`
	Mobile   string `json:"mobile"`
	DevID    string `json:"dev_id"`
	Mac      string `json:"mac"`
}

type SeedApp struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Names        string `json:"names"`
	CustomID     string `json:"custom_id,omitempty"`
	Principal    string `json:"principal,omitempty"`
	ResourceID   string `json:"resource_id"`
	ResourceName string `json:"resource_name"`
	ResourceType int    `json:"resource_type"`
	Type         string `json:"type"`
	Port         int    `json:"port"`
	Target       string `json:"target"`
}

type SeedBinding struct {
	UserID   string `json:"user_id"`
	AppID    string `json:"app_id"`
	Username string `json:"username"`
}

type SeedAuth struct {
	OperateCode string `json:"operate_code"`
	UserCount   int    `json:"user_count"`
	AppCount    int    `json:"app_count"`
	ValidStart  string `json:"valid_start"`
	ValidEnd    string `json:"valid_end"`
}

type SeedDevice struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	DevFp    string `json:"dev_fp"`
	DevName  string `json:"dev_name,omitempty"`
}

type SeedVirtualIP struct {
	VIP  string `json:"vip"`
	VIP6 string `json:"vip6"`
}

type Client struct {
	cfg    Config
	http   *http.Client
	token  string
	cookie string
}

const seedMaxParallel = 8

func boundedParallel(count int, limit int, fn func(int) error) []error {
	if count <= 0 {
		return nil
	}
	if limit <= 0 || limit > count {
		limit = count
	}
	errs := make([]error, count)
	sem := make(chan struct{}, limit)
	var wg sync.WaitGroup
	for i := 0; i < count; i++ {
		i := i
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			errs[i] = fn(i)
		}()
	}
	wg.Wait()
	return errs
}

func main() {
	configPath := flag.String("config", "", "seed config json")
	outputDir := flag.String("output", filepath.Join("results", "seed-loader-"+time.Now().Format("20060102-150405")), "output directory")
	flag.Parse()
	if strings.TrimSpace(*configPath) == "" {
		fmt.Fprintln(os.Stderr, "[ERR] -config is required")
		os.Exit(2)
	}
	cfg, err := loadConfig(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[ERR] load config failed: %v\n", err)
		os.Exit(2)
	}
	if err := validateConfig(&cfg); err != nil {
		fmt.Fprintf(os.Stderr, "[ERR] invalid config: %v\n", err)
		os.Exit(2)
	}
	if err := os.MkdirAll(*outputDir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "[ERR] create output dir failed: %v\n", err)
		os.Exit(2)
	}
	summary := run(cfg)
	if err := writeOutputs(*outputDir, summary); err != nil {
		fmt.Fprintf(os.Stderr, "[ERR] write outputs failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("done. summary: %s\n", filepath.Join(*outputDir, "summary.json"))
	if !summary.Success {
		os.Exit(1)
	}
}

func loadConfig(path string) (Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	return cfg, json.Unmarshal(b, &cfg)
}

func validateConfig(cfg *Config) error {
	cfg.AdminBaseURL = strings.TrimRight(strings.TrimSpace(cfg.AdminBaseURL), "/")
	if cfg.AdminBaseURL == "" {
		return errors.New("admin_base_url is required")
	}
	if _, err := url.ParseRequestURI(cfg.AdminBaseURL); err != nil {
		return fmt.Errorf("admin_base_url invalid: %w", err)
	}
	if cfg.AuthMode == "" {
		cfg.AuthMode = "password"
	}
	if cfg.AuthMode != "password" && cfg.AuthMode != "cookie" && cfg.AuthMode != "token" {
		return errors.New("auth_mode must be password, cookie, or token")
	}
	if cfg.AuthMode == "password" && (strings.TrimSpace(cfg.AdminUsername) == "" || strings.TrimSpace(cfg.AdminPassword) == "") {
		return errors.New("admin_username/admin_password are required in password auth mode")
	}
	if cfg.AuthMode == "cookie" && strings.TrimSpace(cfg.Cookie) == "" {
		return errors.New("cookie is required in cookie auth mode")
	}
	if cfg.AuthMode == "token" && strings.TrimSpace(cfg.AccessToken) == "" {
		return errors.New("access_token is required in token auth mode")
	}
	if cfg.UserCount <= 0 {
		cfg.UserCount = 1
	}
	if cfg.AppCount <= 0 {
		cfg.AppCount = 1
	}
	if len(cfg.AppTypes) == 0 {
		cfg.AppTypes = []string{"l4", "l7", "l4_l7"}
	}
	if cfg.TargetPortStart <= 0 {
		cfg.TargetPortStart = 18080
	}
	if cfg.TargetPortEnd < cfg.TargetPortStart {
		cfg.TargetPortEnd = cfg.TargetPortStart
	}
	if strings.TrimSpace(cfg.AppCenterID) == "" {
		cfg.AppCenterID = "1838776160025145346"
	}
	if strings.TrimSpace(cfg.AppLabelID) == "" {
		cfg.AppLabelID = "1704466587358134274"
	}
	if strings.TrimSpace(cfg.GatewayVIP) == "" {
		cfg.GatewayVIP = "10.255.255.1"
	}
	if !cfg.CreateToolApps {
		cfg.CreateToolApps = true
	}
	if strings.TrimSpace(cfg.ToolTargetIP) == "" {
		// 工具应用回源地址未单独配置时沿用常规应用的目标 IP。
		cfg.ToolTargetIP = strings.TrimSpace(cfg.TargetIP)
	}
	if strings.TrimSpace(cfg.ToolTargetIPMock) == "" {
		cfg.ToolTargetIPMock = ""
	}
	if cfg.IperfAppPort <= 0 {
		cfg.IperfAppPort = 10021
	}
	if cfg.MockAppPort <= 0 {
		cfg.MockAppPort = 10022
	}
	if strings.TrimSpace(cfg.AuthValidStart) == "" {
		cfg.AuthValidStart = time.Now().Format("2006-01-02") + " 00:00:00"
	}
	return nil
}

func run(cfg Config) Summary {
	start := time.Now()
	s := Summary{StartedAt: start, Config: cfg}
	c := NewClient(cfg)
	fmt.Printf("seed task started admin=%s auth=%s users=%d apps_per_type=%d types=%s\n", cfg.AdminBaseURL, cfg.AuthMode, cfg.UserCount, cfg.AppCount, strings.Join(cfg.AppTypes, ","))
	if err := c.Auth(); err != nil {
		s.Errors = append(s.Errors, "auth failed: "+err.Error())
		s.FinishedAt = time.Now()
		return s
	}
	fmt.Println("auth ok")
	if cfg.CleanupBeforeCreate || cfg.CleanupOnly {
		fmt.Println("cleaning existing seeded assets...")
		if err := c.CleanupSeededAssets(cfg); err != nil {
			s.Errors = append(s.Errors, "cleanup seeded assets failed: "+err.Error())
		} else {
			fmt.Println("cleanup done")
		}
	}
	if cfg.CleanupOnly {
		s.Success = len(s.Errors) == 0
		s.Config = cfg
		s.FinishedAt = time.Now()
		fmt.Printf("seed cleanup finished success=%t errors=%d\n", s.Success, len(s.Errors))
		return s
	}
	recordSkipped := func(stage, name, id, reason string) {
		reason = strings.TrimSpace(reason)
		if len(reason) > 300 {
			reason = reason[:300] + "...(truncated)"
		}
		name = strings.TrimSpace(name)
		id = strings.TrimSpace(id)
		s.Skipped = append(s.Skipped, SeedSkip{Stage: stage, Name: name, ID: id, Reason: reason})
		if id != "" {
			fmt.Printf("skip %s %s id=%s reason=%s\n", stage, name, id, reason)
		} else {
			fmt.Printf("skip %s %s reason=%s\n", stage, name, reason)
		}
	}
	if cfg.CreateUserGroup {
		groupName := defaultString(cfg.UserGroupNamePrefix, "性能压测用户组")
		fmt.Printf("creating user group %s...\n", groupName)
		group, err := c.CreateUserGroup(groupName)
		if err != nil {
			if existing, ok := c.FindUserGroupByName(groupName); ok {
				s.UserGroup = existing
				cfg.UserGroupID = firstNonEmpty(existing.ID, cfg.UserGroupID)
				recordSkipped("user_group", groupName, existing.ID, "用户组已存在，复用现有用户组并继续后续步骤: "+err.Error())
				fmt.Printf("user group reused id=%s\n", existing.ID)
			} else {
				s.Errors = append(s.Errors, "create user group failed: "+err.Error())
			}
		} else {
			s.UserGroup = group
			cfg.UserGroupID = firstNonEmpty(group.ID, cfg.UserGroupID)
			fmt.Printf("user group done id=%s\n", group.ID)
		}
	}
	groupMembersAdded := false
	userErrs := 0
	fmt.Printf("creating users parallel=%d...\n", seedMaxParallel)
	type userOutcome struct {
		user    SeedUser
		skipped bool
		reason  string
		err     error
	}
	userOutcomes := make([]userOutcome, cfg.UserCount)
	// 本轮建过组就等 AddUsersToGroup 统一挂组，避免并发创建用户时写同一个刚建的组。
	deferGroup := cfg.CreateUserGroup && s.UserGroup.ID != ""
	boundedParallel(cfg.UserCount, seedMaxParallel, func(i int) error {
		user, err := c.CreateUser(cfg, i, deferGroup)
		if err == nil {
			userOutcomes[i] = userOutcome{user: user}
			return nil
		}
		candidate := buildSeedUser(cfg, i)
		if existing, ok := c.FindUserByUsername(candidate.Username); ok {
			userOutcomes[i] = userOutcome{
				user:    mergeReusedUser(existing, candidate),
				skipped: true,
				reason:  err.Error(),
			}
			return nil
		}
		if isDuplicateBusinessError(err) {
			userOutcomes[i] = userOutcome{skipped: true, reason: err.Error()}
			return nil
		}
		userOutcomes[i] = userOutcome{err: err}
		return err
	})
	createdUserCount := 0
	reusedUserCount := 0
	for i, outcome := range userOutcomes {
		if outcome.skipped {
			if outcome.user.ID != "" {
				s.Users = append(s.Users, outcome.user)
				reusedUserCount++
				recordSkipped("user", outcome.user.Username, outcome.user.ID, "用户已存在，复用现有用户并继续后续绑定/授权: "+outcome.reason)
			} else {
				recordSkipped("user", seedUsername(cfg, i), "", "识别为重复数据，但未能回查现有用户ID，已跳过: "+outcome.reason)
			}
			continue
		}
		if outcome.err != nil {
			userErrs++
			s.Errors = append(s.Errors, fmt.Sprintf("create user %d failed: %v", i+1, outcome.err))
			continue
		}
		s.Users = append(s.Users, outcome.user)
		createdUserCount++
	}
	fmt.Printf("users done created=%d reused=%d failed=%d\n", createdUserCount, reusedUserCount, userErrs)
	if cfg.CreateUserGroup && s.UserGroup.ID != "" && len(s.Users) > 0 {
		fmt.Println("adding users to user group...")
		added, skipped, addErrs := c.AddUsersToGroupResilient(s.UserGroup, s.Users)
		for _, user := range skipped {
			recordSkipped("user_group_member", user.Username, user.ID, "用户已在用户组中，跳过重复添加")
		}
		if len(addErrs) > 0 {
			for _, err := range addErrs {
				s.Errors = append(s.Errors, "add users to group failed: "+err.Error())
			}
		} else {
			groupMembersAdded = true
			fmt.Printf("user group members done group=%s added=%d skipped=%d\n", s.UserGroup.ID, added, len(skipped))
		}
	}
	appErrs := 0
	fmt.Printf("creating apps parallel=%d...\n", seedMaxParallel)
	type appTask struct {
		typ   string
		index int
	}
	appTasks := make([]appTask, 0, len(cfg.AppTypes)*cfg.AppCount)
	for _, typ := range cfg.AppTypes {
		for i := 0; i < cfg.AppCount; i++ {
			appTasks = append(appTasks, appTask{typ: typ, index: i})
		}
	}
	type appOutcome struct {
		app     SeedApp
		skipped bool
		reason  string
		err     error
	}
	appOutcomes := make([]appOutcome, len(appTasks))
	boundedParallel(len(appTasks), seedMaxParallel, func(i int) error {
		task := appTasks[i]
		generated := SeedApp{
			Name:   seedAppName(cfg, task.typ, task.index),
			Type:   task.typ,
			Port:   seedAppPort(cfg, task.typ, task.index),
			Target: seedAppTargetIP(cfg, task.typ, task.index),
		}
		app, err := c.CreateApp(cfg, task.typ, task.index)
		if err == nil {
			appOutcomes[i] = appOutcome{app: app}
			return nil
		}
		if existing, ok := c.FindAppByName(generated.Name); ok {
			appOutcomes[i] = appOutcome{
				app:     mergeReusedApp(existing, generated),
				skipped: true,
				reason:  err.Error(),
			}
			return nil
		}
		if isDuplicateBusinessError(err) {
			appOutcomes[i] = appOutcome{skipped: true, reason: err.Error()}
			return nil
		}
		appOutcomes[i] = appOutcome{err: err}
		return err
	})
	createdAppCount := 0
	reusedAppCount := 0
	for i, outcome := range appOutcomes {
		task := appTasks[i]
		if outcome.skipped {
			if outcome.app.ID != "" {
				s.Apps = append(s.Apps, outcome.app)
				reusedAppCount++
				recordSkipped("app", outcome.app.Name, outcome.app.ID, "应用已存在，复用现有应用并继续后续绑定/授权: "+outcome.reason)
			} else {
				recordSkipped("app", seedAppName(cfg, task.typ, task.index), "", "识别为重复数据，但未能回查现有应用ID，已跳过: "+outcome.reason)
			}
			continue
		}
		if outcome.err != nil {
			appErrs++
			s.Errors = append(s.Errors, fmt.Sprintf("create app %s/%d failed: %v", task.typ, task.index+1, outcome.err))
			continue
		}
		s.Apps = append(s.Apps, outcome.app)
		createdAppCount++
	}
	if cfg.CreateToolApps {
		// 工具应用编号按本轮计划中的常规应用总数固定，避免某次常规应用失败时编号漂移，
		// 导致重复执行时误把已有 iperf/mock 应用当成新应用再建一份。
		normalAppCount := len(appTasks)
		toolTasks := []struct {
			typ  string
			next int
		}{
			{typ: "iperf", next: normalAppCount},
			{typ: "mock", next: normalAppCount + 1},
		}
		toolOutcomes := make([]appOutcome, len(toolTasks))
		boundedParallel(len(toolTasks), seedMaxParallel, func(i int) error {
			task := toolTasks[i]
			port, _, _, targetIP := seedToolAppMeta(cfg, task.typ)
			generated := SeedApp{
				Name:   seedToolAppName(cfg, task.typ, task.next),
				Type:   task.typ,
				Port:   port,
				Target: targetIP,
			}
			if existing, ok := c.FindToolApp(cfg, task.typ, generated.Name); ok {
				toolOutcomes[i] = appOutcome{
					app:     mergeReusedApp(existing, generated),
					skipped: true,
					reason:  "已存在同前缀/同端口工具应用，复用现有应用",
				}
				return nil
			}
			app, err := c.CreateToolApp(cfg, task.typ, task.next)
			if err == nil {
				toolOutcomes[i] = appOutcome{app: app}
				return nil
			}
			if existing, ok := c.FindAppByName(generated.Name); ok {
				toolOutcomes[i] = appOutcome{
					app:     mergeReusedApp(existing, generated),
					skipped: true,
					reason:  err.Error(),
				}
				return nil
			}
			if existing, ok := c.FindToolApp(cfg, task.typ, generated.Name); ok {
				toolOutcomes[i] = appOutcome{
					app:     mergeReusedApp(existing, generated),
					skipped: true,
					reason:  err.Error(),
				}
				return nil
			}
			if isDuplicateBusinessError(err) {
				toolOutcomes[i] = appOutcome{skipped: true, reason: err.Error()}
				return nil
			}
			toolOutcomes[i] = appOutcome{err: err}
			return err
		})
		for i, outcome := range toolOutcomes {
			task := toolTasks[i]
			if outcome.skipped {
				if outcome.app.ID != "" {
					s.Apps = append(s.Apps, outcome.app)
					reusedAppCount++
					recordSkipped("tool_app", outcome.app.Name, outcome.app.ID, "工具应用已存在，复用现有应用并继续后续绑定/授权: "+outcome.reason)
				} else {
					recordSkipped("tool_app", seedToolAppName(cfg, task.typ, task.next), "", "识别为重复数据，但未能回查现有工具应用ID，已跳过: "+outcome.reason)
				}
				continue
			}
			if outcome.err != nil {
				appErrs++
				s.Errors = append(s.Errors, fmt.Sprintf("create tool app %s failed: %v", task.typ, outcome.err))
				continue
			}
			s.Apps = append(s.Apps, outcome.app)
			createdAppCount++
		}
	}
	fmt.Printf("apps done created=%d reused=%d failed=%d\n", createdAppCount, reusedAppCount, appErrs)
	if cfg.BindAppAccount {
		bindErrs := 0
		fmt.Printf("binding app accounts parallel=%d...\n", seedMaxParallel)
		type bindTask struct {
			user SeedUser
			app  SeedApp
		}
		bindTasks := make([]bindTask, 0, len(s.Users)*len(s.Apps))
		for _, user := range s.Users {
			for _, app := range s.Apps {
				bindTasks = append(bindTasks, bindTask{user: user, app: app})
			}
		}
		type bindOutcome struct {
			binding SeedBinding
			skipped bool
			reason  string
			err     error
		}
		bindOutcomes := make([]bindOutcome, len(bindTasks))
		boundedParallel(len(bindTasks), seedMaxParallel, func(i int) error {
			task := bindTasks[i]
			binding, err := c.BindAppAccount(cfg, task.user, task.app)
			if err == nil {
				bindOutcomes[i] = bindOutcome{binding: binding}
				return nil
			}
			if isDuplicateBusinessError(err) {
				bindOutcomes[i] = bindOutcome{
					binding: SeedBinding{UserID: task.user.ID, AppID: task.app.ID, Username: cfg.AppAccountUsername},
					skipped: true,
					reason:  err.Error(),
				}
				return nil
			}
			bindOutcomes[i] = bindOutcome{err: err}
			return err
		})
		createdBindingCount := 0
		skippedBindingCount := 0
		for i, outcome := range bindOutcomes {
			task := bindTasks[i]
			if outcome.skipped {
				s.Bindings = append(s.Bindings, outcome.binding)
				skippedBindingCount++
				recordSkipped("app_account_binding", fmt.Sprintf("%s -> %s", firstNonEmpty(task.user.Username, task.user.ID), firstNonEmpty(task.app.Name, task.app.ID)), "", "应用账号绑定已存在，跳过重复创建: "+outcome.reason)
				continue
			}
			if outcome.err != nil {
				bindErrs++
				s.Errors = append(s.Errors, fmt.Sprintf("bind app account user=%s app=%s failed: %v", task.user.ID, task.app.ID, outcome.err))
				continue
			}
			s.Bindings = append(s.Bindings, outcome.binding)
			createdBindingCount++
		}
		fmt.Printf("app account bindings done created=%d skipped=%d failed=%d\n", createdBindingCount, skippedBindingCount, bindErrs)
	}
	if cfg.AuthorizeApps {
		fmt.Println("authorizing users to apps...")
		var auth SeedAuth
		var err error
		useGroupAuth := groupMembersAdded && s.UserGroup.ID != ""
		if useGroupAuth {
			auth, err = c.AuthorizeUserGroupToApps(cfg, s.UserGroup, s.Apps)
		} else {
			auth, err = c.AuthorizeUsersToApps(cfg, s.Users, s.Apps)
		}
		if err != nil {
			if isDuplicateBusinessError(err) {
				if useGroupAuth {
					auth = SeedAuth{UserCount: 0, AppCount: len(s.Apps), ValidStart: cfg.AuthValidStart, ValidEnd: cfg.AuthValidEnd}
					recordSkipped("authorization", s.UserGroup.Name, s.UserGroup.ID, "用户组授权已存在，跳过重复授权: "+err.Error())
				} else {
					auth = SeedAuth{UserCount: len(s.Users), AppCount: len(s.Apps), ValidStart: cfg.AuthValidStart, ValidEnd: cfg.AuthValidEnd}
					recordSkipped("authorization", fmt.Sprintf("%d users -> %d apps", len(s.Users), len(s.Apps)), "", "授权关系已存在，跳过重复授权: "+err.Error())
				}
				s.Auths = append(s.Auths, auth)
				fmt.Printf("authorizations skipped (already exists) users=%d apps=%d\n", auth.UserCount, auth.AppCount)
			} else {
				s.Errors = append(s.Errors, "authorize users/apps failed: "+err.Error())
				fmt.Println("authorizations done success=0 failed=1")
			}
		} else {
			s.Auths = append(s.Auths, auth)
			fmt.Printf("authorizations done users=%d apps=%d\n", auth.UserCount, auth.AppCount)
		}
	}
	s.Success = len(s.Errors) == 0
	s.Config = cfg
	s.FinishedAt = time.Now()
	fmt.Printf("seed task finished success=%t users=%d apps=%d bindings=%d authorizations=%d skipped=%d errors=%d\n", s.Success, len(s.Users), len(s.Apps), len(s.Bindings), len(s.Auths), len(s.Skipped), len(s.Errors))
	return s
}

func NewClient(cfg Config) *Client {
	return &Client{
		cfg: cfg,
		http: &http.Client{
			Timeout:   120 * time.Second,
			Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}}, //nolint:gosec
		},
		cookie: cfg.Cookie,
	}
}

func (c *Client) Auth() error {
	if c.cfg.AuthMode == "cookie" {
		return nil
	}
	if c.cfg.AuthMode == "token" {
		c.token = normalizeAccessToken(c.cfg.AccessToken)
		return nil
	}
	encryptedPassword, err := encryptAdminPassword(c.cfg.AdminPassword, time.Now())
	if err != nil {
		return err
	}
	values := url.Values{}
	values.Set("username", c.cfg.AdminUsername)
	values.Set("password", encryptedPassword)
	if strings.TrimSpace(c.cfg.CaptchaToken) != "" {
		values.Set("captchaToken", strings.TrimSpace(c.cfg.CaptchaToken))
	}
	query := url.Values{}
	query.Set("randomStr", strings.TrimSpace(c.cfg.LoginRandomStr))
	query.Set("code", strings.TrimSpace(c.cfg.LoginCode))
	query.Set("grant_type", "password")
	query.Set("scope", "server")
	req, err := http.NewRequest(http.MethodPost, c.cfg.AdminBaseURL+"/identity/oauth2/token?"+query.Encode(), strings.NewReader(values.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if basic := firstNonEmpty(strings.TrimSpace(c.cfg.OAuthBasic), "Basic cGlnOnBpZw=="); basic != "" {
		req.Header.Set("Authorization", basic)
	}
	var out map[string]any
	if err := c.do(req, &out); err != nil {
		return err
	}
	c.token = firstNonEmpty(
		stringPath(out, "access_token"),
		stringPath(out, "accessToken"),
		stringPath(out, "token"),
		stringPath(out, "data.access_token"),
		stringPath(out, "data.accessToken"),
		stringPath(out, "data.token"),
		stringPath(out, "data.content.access_token"),
		stringPath(out, "data.content.accessToken"),
		stringPath(out, "data.content.token"),
		stringPath(out, "result.access_token"),
		stringPath(out, "result.accessToken"),
		stringPath(out, "result.token"),
	)
	if c.token == "" {
		message := fmt.Sprintf("access_token not found in auth response; top-level keys=%s; response=%s", mapKeys(out), compactJSON(out, 800))
		if strings.TrimSpace(c.cfg.CaptchaToken) == "" && strings.TrimSpace(c.cfg.LoginCode) == "" {
			message += "; if management login requires captcha, fill login_random_str/login_code or captcha_token, or switch to Cookie login"
		}
		return errors.New(message)
	}
	return nil
}

func normalizeAccessToken(value string) string {
	value = strings.TrimSpace(value)
	if strings.HasPrefix(strings.ToLower(value), "bearer ") {
		return strings.TrimSpace(value[len("bearer "):])
	}
	return value
}

// 管理端登录页使用 CryptoJS AES-CBC + ZeroPadding 加密 password + 当前时间后缀：
// key/iv 均为 16 字节 UTF-8 字符串，明文为 password + ddHHmmss（如 16090807），
// 结果取标准 Base64。这里与浏览器逐字节一致，避免明文提交被服务端拒绝。
func encryptAdminPassword(password string, now time.Time) (string, error) {
	return encryptAdminPasswordWithSuffix(password, now.Format("02150405"))
}

func encryptAdminPasswordWithSuffix(password, suffix string) (string, error) {
	key := []byte("xd@#%151010.!-12")
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	plain := []byte(password + suffix)
	if remainder := len(plain) % aes.BlockSize; remainder != 0 {
		plain = append(plain, bytes.Repeat([]byte{0}, aes.BlockSize-remainder)...)
	}
	ciphertext := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, key).CryptBlocks(ciphertext, plain)
	return base64.StdEncoding.EncodeToString(ciphertext), nil
}

func (c *Client) CreateUserGroup(name string) (SeedUserGroup, error) {
	body := map[string]any{
		"groupName": name,
		"groupDesc": name,
	}
	var out map[string]any
	if err := c.postJSON("/identity/businessusergroup/save", body, &out); err != nil {
		return SeedUserGroup{}, err
	}
	return SeedUserGroup{ID: extractID(out), Name: name}, nil
}

func (c *Client) AddUsersToGroup(group SeedUserGroup, users []SeedUser) error {
	if group.ID == "" {
		return errors.New("group_id is required")
	}
	list := make([]map[string]any, 0, len(users))
	for _, user := range users {
		if user.ID == "" {
			continue
		}
		list = append(list, map[string]any{
			"userId":   user.ID,
			"username": user.Username,
		})
	}
	if len(list) == 0 {
		return errors.New("no users with id to add")
	}
	body := map[string]any{
		"businessUserGroup": map[string]any{
			"groupId":   group.ID,
			"groupName": group.Name,
		},
		"businessUserList": list,
	}
	var out map[string]any
	return c.postJSON("/identity/businessusergroup/addUserGroupRel", body, &out)
}

// AddUsersToGroupResilient 先整批添加成员；若平台因「部分成员已在组内」而拒绝整批请求，
// 则退化为逐用户添加，已存在成员记为跳过，缺失成员仍补进用户组。
func (c *Client) AddUsersToGroupResilient(group SeedUserGroup, users []SeedUser) (added int, skipped []SeedUser, errs []error) {
	unique := make([]SeedUser, 0, len(users))
	seen := map[string]bool{}
	for _, user := range users {
		id := strings.TrimSpace(user.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, user)
	}
	if len(unique) == 0 {
		return 0, nil, []error{errors.New("no users with id to add")}
	}
	batchErr := c.AddUsersToGroup(group, unique)
	if batchErr == nil {
		return len(unique), nil, nil
	}
	if len(unique) == 1 {
		if isDuplicateBusinessError(batchErr) {
			return 0, unique, nil
		}
		return 0, nil, []error{batchErr}
	}
	if !isDuplicateBusinessError(batchErr) && !strings.Contains(strings.ToLower(batchErr.Error()), "business code=") {
		return 0, nil, []error{batchErr}
	}
	for _, user := range unique {
		if addErr := c.AddUsersToGroup(group, []SeedUser{user}); addErr != nil {
			if isDuplicateBusinessError(addErr) {
				skipped = append(skipped, user)
				continue
			}
			errs = append(errs, fmt.Errorf("add user %s: %w", user.Username, addErr))
			continue
		}
		added++
	}
	return added, skipped, errs
}

func isDuplicateBusinessError(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	for _, marker := range []string{
		"已存在", "已授权", "已绑定", "重复", "唯一", "同名",
		"duplicate", "already", "exists", "exsit", "unique", "conflict",
	} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func (c *Client) FindUserGroupByName(name string) (SeedUserGroup, bool) {
	wanted := strings.TrimSpace(name)
	if wanted == "" {
		return SeedUserGroup{}, false
	}
	groups, err := c.ListUserGroups(wanted)
	if err != nil {
		return SeedUserGroup{}, false
	}
	for _, group := range groups {
		if strings.TrimSpace(group.Name) == wanted && strings.TrimSpace(group.ID) != "" {
			return group, true
		}
	}
	return SeedUserGroup{}, false
}

func (c *Client) FindUserByUsername(username string) (SeedUser, bool) {
	wanted := strings.TrimSpace(username)
	if wanted == "" {
		return SeedUser{}, false
	}
	users, err := c.ListUsers(wanted)
	if err != nil {
		return SeedUser{}, false
	}
	for _, user := range users {
		if strings.TrimSpace(user.Username) == wanted && strings.TrimSpace(user.ID) != "" {
			return user, true
		}
	}
	return SeedUser{}, false
}

func (c *Client) FindAppByName(name string) (SeedApp, bool) {
	wanted := strings.TrimSpace(name)
	if wanted == "" {
		return SeedApp{}, false
	}
	apps, err := c.ListApps(wanted)
	if err != nil {
		return SeedApp{}, false
	}
	for _, app := range apps {
		if strings.TrimSpace(app.ID) == "" {
			continue
		}
		if strings.TrimSpace(app.CustomID) == wanted || strings.TrimSpace(app.Names) == wanted || strings.TrimSpace(app.Name) == wanted {
			return app, true
		}
	}
	return SeedApp{}, false
}

// FindToolApp 按优先级复用已存在的工具应用：
// 1) 本轮期望的精确名称；2) 同名前缀且同监听端口（兼容历史按 len(s.Apps) 编号的 iperf009/mock010）。
func (c *Client) FindToolApp(cfg Config, typ, preferredName string) (SeedApp, bool) {
	if existing, ok := c.FindAppByName(preferredName); ok {
		return existing, true
	}
	prefix := defaultString(cfg.AppNamePrefix, "性能压测应用") + typ
	desiredPort := cfg.MockAppPort
	if typ == "iperf" {
		desiredPort = cfg.IperfAppPort
	}
	apps, err := c.ListApps(prefix)
	if err != nil {
		return SeedApp{}, false
	}
	var fallback SeedApp
	for _, app := range apps {
		if strings.TrimSpace(app.ID) == "" {
			continue
		}
		marker := firstNonEmpty(app.CustomID, app.Names, app.Name)
		if !strings.HasPrefix(strings.TrimSpace(marker), prefix) {
			continue
		}
		if desiredPort > 0 && app.Port == desiredPort {
			return app, true
		}
		if fallback.ID == "" && (desiredPort <= 0 || app.Port == 0) {
			fallback = app
		}
	}
	if fallback.ID != "" {
		return fallback, true
	}
	return SeedApp{}, false
}

func (c *Client) CleanupSeededAssets(cfg Config) error {
	var errs []string
	if cfg.CleanupDevices {
		if err := c.ReleaseVirtualIPsByUsernamePrefix(defaultString(cfg.UsernamePrefix, "test")); err != nil {
			errs = append(errs, "release virtual ips: "+err.Error())
		}
		if err := c.DeleteDevicesByFingerprintsOrUser(defaultString(cfg.UsernamePrefix, "test"), cfg.CleanupDeviceFPs); err != nil {
			errs = append(errs, "delete devices: "+err.Error())
		}
	}
	if err := c.DeleteUserGroupsByNamePrefix(defaultString(cfg.UserGroupNamePrefix, "性能压测用户组")); err != nil {
		errs = append(errs, "delete user groups: "+err.Error())
	}
	if err := c.DeleteAppsByNamePrefix(defaultString(cfg.AppNamePrefix, "性能压测应用")); err != nil {
		errs = append(errs, "delete apps: "+err.Error())
	}
	if err := c.DeleteUsersByUsernamePrefix(defaultString(cfg.UsernamePrefix, "test")); err != nil {
		errs = append(errs, "delete users: "+err.Error())
	}
	if len(errs) > 0 {
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

func (c *Client) DeleteUserGroupsByNamePrefix(prefix string) error {
	groups, err := c.ListUserGroups(prefix)
	if err != nil {
		return err
	}
	for _, group := range groups {
		id := group.ID
		if id == "" || !strings.HasPrefix(group.Name, prefix) {
			continue
		}
		var out map[string]any
		if err := c.postJSON("/identity/businessusergroup/delete/"+url.PathEscape(id), []string{id}, &out); err != nil {
			return err
		}
	}
	return nil
}

func (c *Client) DeleteAppsByNamePrefix(prefix string) error {
	apps, err := c.ListApps(prefix)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(apps))
	for _, app := range apps {
		if app.ID != "" && isSeedApp(app, prefix) {
			ids = append(ids, app.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var out map[string]any
	return c.postJSON("/identity/appManage/deleteBatch", ids, &out)
}

func isSeedApp(app SeedApp, prefix string) bool {
	if strings.HasPrefix(app.Name, prefix) || strings.HasPrefix(app.Names, prefix) || strings.HasPrefix(app.CustomID, prefix) {
		return true
	}
	return app.Principal == "seed-loader" && strings.Contains(app.Name+app.Names+app.CustomID, "性能压测")
}

func (c *Client) DeleteUsersByUsernamePrefix(prefix string) error {
	users, err := c.ListUsers(prefix)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(users))
	for _, user := range users {
		if user.ID != "" && strings.HasPrefix(user.Username, prefix) {
			ids = append(ids, user.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	values := url.Values{}
	values.Set("userIds", strings.Join(ids, ","))
	var out map[string]any
	return c.postForm("/identity/businessuser/batchDelete", values, &out)
}

func (c *Client) ReleaseVirtualIPsByUsernamePrefix(usernamePrefix string) error {
	users, err := c.ListUsers(usernamePrefix)
	if err != nil {
		return err
	}
	filtered := make([]SeedUser, 0, len(users))
	for _, user := range users {
		if strings.HasPrefix(user.Username, usernamePrefix) {
			filtered = append(filtered, user)
		}
	}
	var mu sync.Mutex
	allIPs := make([]SeedVirtualIP, 0)
	listErrors := boundedParallel(len(filtered), seedMaxParallel, func(i int) error {
		user := filtered[i]
		ips, err := c.ListVirtualIPsByUsername(user.Username)
		if err != nil {
			return fmt.Errorf("list user=%s: %w", user.Username, err)
		}
		mu.Lock()
		allIPs = append(allIPs, ips...)
		mu.Unlock()
		return nil
	})
	var errs []string
	for _, err := range listErrors {
		if err != nil {
			errs = append(errs, err.Error())
		}
	}
	seen := map[string]bool{}
	uniqueIPs := make([]SeedVirtualIP, 0, len(allIPs))
	for _, ip := range allIPs {
		key := ip.VIP + "|" + ip.VIP6
		if key == "|" || seen[key] {
			continue
		}
		seen[key] = true
		uniqueIPs = append(uniqueIPs, ip)
	}
	releaseErrors := boundedParallel(len(uniqueIPs), seedMaxParallel, func(i int) error {
		ip := uniqueIPs[i]
		if err := c.ReleaseVirtualIP(ip); err != nil {
			return fmt.Errorf("release vip=%s vip6=%s: %w", ip.VIP, ip.VIP6, err)
		}
		return nil
	})
	for _, err := range releaseErrors {
		if err != nil {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) > 0 {
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

func (c *Client) DeleteDevicesByFingerprintsOrUser(usernamePrefix string, devFps []string) error {
	devicesByID := map[string]SeedDevice{}
	add := func(devices []SeedDevice) {
		for _, device := range devices {
			if device.ID != "" {
				devicesByID[device.ID] = device
			}
		}
	}
	exactFingerprints := make([]string, 0, len(devFps))
	seen := map[string]bool{}
	for _, raw := range devFps {
		devFp := strings.TrimSpace(raw)
		if devFp != "" && !seen[devFp] {
			seen[devFp] = true
			exactFingerprints = append(exactFingerprints, devFp)
		}
	}
	if len(exactFingerprints) > 0 {
		for _, devFp := range exactFingerprints {
			devices, err := c.ListDevices("", devFp)
			if err != nil {
				return err
			}
			for _, device := range devices {
				if device.DevFp == devFp {
					add([]SeedDevice{device})
				}
			}
		}
	} else if strings.TrimSpace(usernamePrefix) != "" {
		devices, err := c.ListDevices(usernamePrefix, "")
		if err != nil {
			return err
		}
		for _, device := range devices {
			if strings.HasPrefix(device.Username, usernamePrefix) {
				add([]SeedDevice{device})
			}
		}
	}
	ids := make([]string, 0, len(devicesByID))
	for id := range devicesByID {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	errs := boundedParallel(len(ids), seedMaxParallel, func(i int) error {
		var out map[string]any
		return c.getJSON("/identity/device/del?ids="+url.QueryEscape(ids[i]), &out)
	})
	var messages []string
	for i, err := range errs {
		if err != nil {
			messages = append(messages, fmt.Sprintf("delete device id=%s: %v", ids[i], err))
		}
	}
	if len(messages) > 0 {
		return errors.New(strings.Join(messages, "; "))
	}
	return nil
}

// deferGroup 为 true 时不在创建请求里写 groupIds：组员关系统一随后由 AddUsersToGroup 补。
// 实测并发创建用户 + groupIds 指向同一轮里刚建好的组，平台会随机回 1121S0999 操作失败。
func (c *Client) CreateUser(cfg Config, index int, deferGroup bool) (SeedUser, error) {
	user := buildSeedUser(cfg, index)
	groupIDs := []string{}
	if !deferGroup && strings.TrimSpace(cfg.UserGroupID) != "" {
		groupIDs = append(groupIDs, strings.TrimSpace(cfg.UserGroupID))
	}
	body := map[string]any{
		"passwordType": "0",
		"deptId":       cfg.DeptID,
		"groupIds":     groupIDs,
		"type":         "0",
		"username":     user.Username,
		"nickname":     user.Nickname,
		"email":        user.Email,
		"mobile":       user.Mobile,
		"password":     cfg.UserPassword,
		"validStart":   "",
		"validEnd":     "",
	}
	var out map[string]any
	if err := c.postJSON("/identity/businessuser/save", body, &out); err != nil {
		return SeedUser{}, err
	}
	user.ID = extractID(out)
	return user, nil
}

func seedUsername(cfg Config, index int) string {
	return fmt.Sprintf("%s%d", defaultString(cfg.UsernamePrefix, "test"), index+1)
}

func buildSeedUser(cfg Config, index int) SeedUser {
	r := rand.New(rand.NewSource(time.Now().UnixNano() + int64(index)))
	username := seedUsername(cfg, index)
	return SeedUser{
		Username: username,
		Nickname: username,
		Email:    username + "@qq.com",
		Mobile:   fmt.Sprintf("135%08d", r.Intn(100000000)),
		DevID:    fmt.Sprintf("seed-dev-%s-%03d", time.Now().Format("150405"), index+1),
		Mac:      fmt.Sprintf("02:00:%02x:%02x:%02x:%02x", (index>>16)&0xff, (index>>8)&0xff, index&0xff, r.Intn(255)),
	}
}

func mergeReusedUser(existing, generated SeedUser) SeedUser {
	user := existing
	if strings.TrimSpace(user.Username) == "" {
		user.Username = generated.Username
	}
	if strings.TrimSpace(user.Nickname) == "" {
		user.Nickname = firstNonEmpty(generated.Nickname, user.Username)
	}
	if strings.TrimSpace(user.Email) == "" {
		user.Email = generated.Email
	}
	if strings.TrimSpace(user.Mobile) == "" {
		user.Mobile = generated.Mobile
	}
	if strings.TrimSpace(user.DevID) == "" {
		user.DevID = generated.DevID
	}
	if strings.TrimSpace(user.Mac) == "" {
		user.Mac = generated.Mac
	}
	return user
}

func seedAppName(cfg Config, typ string, index int) string {
	label := map[string]string{"l4": "4层应用", "l7": "7层应用", "l4_l7": "4加7层应用"}[typ]
	if label == "" {
		label = typ
	}
	return fmt.Sprintf("%s%s%03d", defaultString(cfg.AppNamePrefix, "性能压测应用"), label, index+1)
}

func mergeReusedApp(existing, generated SeedApp) SeedApp {
	app := existing
	app.ID = firstNonEmpty(app.ID, app.ResourceID)
	app.ResourceID = firstNonEmpty(app.ResourceID, app.ID)
	app.Name = firstNonEmpty(app.Name, generated.Name)
	app.Names = firstNonEmpty(app.Names, app.Name)
	app.CustomID = firstNonEmpty(app.CustomID, generated.Name)
	app.ResourceName = firstNonEmpty(app.ResourceName, app.Name)
	app.ResourceType = nonZeroInt(app.ResourceType, 1)
	app.Type = firstNonEmpty(generated.Type, app.Type)
	if app.Port <= 0 {
		app.Port = generated.Port
	}
	app.Target = firstNonEmpty(app.Target, generated.Target)
	return app
}

func (c *Client) CreateApp(cfg Config, typ string, index int) (SeedApp, error) {
	port := seedAppPort(cfg, typ, index)
	name := seedAppName(cfg, typ, index)
	app := SeedApp{Name: name, Type: typ, Port: port}
	proxyModel := map[string]string{"l4": "1", "l7": "2", "l4_l7": "3"}[typ]
	targetIP := seedAppTargetIP(cfg, typ, index)
	gatewayVIP := firstNonEmpty(strings.TrimSpace(cfg.GatewayVIP), "10.255.255.1")
	appID := fmt.Sprintf("e84b565eeef8b099%s%s%06d", time.Now().Format("15040500"), appTypeIDSegment(typ), index+1)
	body := map[string]any{
		"proxyModel":       proxyModel,
		"checkboxdisabled": false,
		"id":               appID,
		"fileList": []map[string]any{{
			"uid":    time.Now().UnixMilli(),
			"url":    "",
			"name":   "bs.png",
			"status": "success",
		}},
		"customId":         name,
		"names":            name,
		"principal":        "seed-loader",
		"phoneEmail":       "seed-loader@example.test",
		"descriptions":     "",
		"checked":          false,
		"groupIds":         []string{"default_group"},
		"groupName":        "",
		"iconId":           "default_bs_png",
		"groupIdsnew":      "1",
		"addressType":      "1",
		"releaseStartTime": "",
		"releaseEndTime":   "",
		"releaseStatus":    "1",
		"centerId":         cfg.AppCenterID,
		"localDnsId":       "",
		"displayStatus":    "1",
		"homePagePath":     "/",
		"appLabelIds":      []string{cfg.AppLabelID},
		"openType":         "0",
		"evokeConfig":      []any{},
		"templateMark":     "web",
	}
	if typ == "l4" || typ == "l4_l7" {
		app.Target = targetIP
	}
	if typ == "l7" || typ == "l4_l7" {
		app.Target = targetIP
	}
	switch typ {
	case "l4":
		l4Config := map[string]any{
			"proxyModel":  "1",
			"addressType": "1",
			"stackType":   "1",
			"config": []map[string]any{{
				"ip":       targetIP,
				"port":     fmt.Sprintf("%d/%d", port, port),
				"protocol": "http",
				"type":     "ipv4",
			}},
			"loadType": "",
		}
		body["stackType"] = "1"
		body["loadType"] = "1"
		body["addrList"] = []map[string]any{l4Addr(targetIP, port)}
		body["addripv6List"] = []map[string]any{emptyIPv6Addr()}
		body["addrdomainList"] = []map[string]any{emptyDomainAddr()}
		body["releaseConfigJson"] = mustJSON(l4Config)
		body["accessConfigJson"] = mustJSON(l4Config)
		body["displayType"] = []string{"2", "3", "4", "5", "6"}
	case "l7":
		release := reverseReleaseConfig(port, gatewayVIP, targetIP)
		access := reverseAccessConfigIP(targetIP, port)
		body["config"] = []map[string]any{{"ip": targetIP, "port": fmt.Sprintf("%d", port), "protocol": "http", "type": "ipv4"}}
		body["loadType"] = " "
		body["loadTypeOptions"] = " "
		body["listenPort"] = port
		body["type"] = "ipv4"
		body["configip"] = []map[string]any{ipConfig(gatewayVIP, port), ipConfig(targetIP, port)}
		body["configdomin"] = []map[string]any{{"domain": "", "port": port, "protocol": "http"}}
		body["releaseConfigJson"] = mustJSON(release)
		body["accessConfigJson"] = mustJSON(access)
		body["certId"] = ""
		body["displayType"] = []string{"3", "4", "2", "5"}
	case "l4_l7":
		release := reverseReleaseConfig(port, gatewayVIP, targetIP)
		access := reverseAccessConfigIP(targetIP, port)
		body["config"] = []map[string]any{{"ip": targetIP, "port": fmt.Sprintf("%d", port), "protocol": "http", "type": "ipv4"}}
		body["loadType"] = " "
		body["loadTypeOptions"] = " "
		body["listenPort"] = port
		body["type"] = "ipv4"
		body["configip"] = []map[string]any{ipConfig(gatewayVIP, port), ipConfig(targetIP, port)}
		body["configdomin"] = []map[string]any{{"domain": "", "port": port, "protocol": "http"}}
		body["releaseConfigJson"] = mustJSON(release)
		body["accessConfigJson"] = mustJSON(access)
		body["certId"] = ""
		body["displayType"] = []string{"3", "4", "2"}
	}
	var out map[string]any
	if err := c.postJSON("/identity/appManage/save", body, &out); err != nil {
		return SeedApp{}, err
	}
	app.ID = extractID(out)
	app.Names = app.Name
	app.ResourceID = app.ID
	app.ResourceName = app.Name
	app.ResourceType = 1
	return app, nil
}

func seedToolAppMeta(cfg Config, typ string) (port int, protocol string, appProtocol []string, targetIP string) {
	if typ == "iperf" {
		port = cfg.IperfAppPort
		appProtocol = []string{"http", "udp", "tcp"}
		// 平台按斜杠拼接协议串（实测 "http/udp/tcp"、"tcp/udp" 可用，逗号串被拒：
		// business code=1121B3118 应用协议不合法）。
		protocol = strings.Join(appProtocol, "/")
		targetIP = cfg.ToolTargetIP
	} else if typ == "mock" {
		port = cfg.MockAppPort
		appProtocol = []string{"http"}
		protocol = "http"
		targetIP = cfg.ToolTargetIPMock
		if targetIP == "" {
			targetIP = cfg.ToolTargetIP
		}
	}
	targetIP = firstNonEmpty(strings.TrimSpace(targetIP), strings.TrimSpace(cfg.TargetIP), "192.153.0.33")
	return port, protocol, appProtocol, targetIP
}

func seedToolAppName(cfg Config, typ string, index int) string {
	return fmt.Sprintf("%s%s%03d", defaultString(cfg.AppNamePrefix, "性能压测应用"), typ, index+1)
}

func (c *Client) CreateToolApp(cfg Config, typ string, index int) (SeedApp, error) {
	port, protocol, appProtocol, targetIP := seedToolAppMeta(cfg, typ)
	name := seedToolAppName(cfg, typ, index)
	app := SeedApp{Name: name, Type: typ, Port: port}
	proxyModel := "1"
	appID := fmt.Sprintf("e84b565eeef8b099%s%s%06d", time.Now().Format("15040500"), appTypeIDSegment(typ), index+1)
	body := map[string]any{
		"proxyModel":       proxyModel,
		"checkboxdisabled": false,
		"id":               appID,
		"fileList": []map[string]any{{
			"uid":    time.Now().UnixMilli(),
			"url":    "",
			"name":   "bs.png",
			"status": "success",
		}},
		"customId":         name,
		"names":            name,
		"principal":        "seed-loader",
		"phoneEmail":       "seed-loader@example.test",
		"descriptions":     "",
		"checked":          false,
		"groupIds":         []string{"default_group"},
		"groupName":        "",
		"iconId":           "default_bs_png",
		"groupIdsnew":      "1",
		"addressType":      "1",
		"releaseStartTime": "",
		"releaseEndTime":   "",
		"releaseStatus":    "1",
		"centerId":         cfg.AppCenterID,
		"localDnsId":       "",
		"displayStatus":    "1",
		"homePagePath":     "/",
		"appLabelIds":      []string{cfg.AppLabelID},
		"openType":         "0",
		"evokeConfig":      []any{},
		"templateMark":     "web",
	}
	if typ == "iperf" || typ == "mock" {
		app.Target = targetIP
	}
	switch typ {
	case "iperf":
		l4Config := map[string]any{
			"proxyModel":  "1",
			"addressType": "1",
			"stackType":   "1",
			"config": []map[string]any{{
				"ip":       targetIP,
				"port":     fmt.Sprintf("%d/%d", port, port),
				"protocol": protocol,
				"type":     "ipv4",
			}},
			"loadType": "",
		}
		body["stackType"] = "1"
		body["loadType"] = "1"
		body["addrList"] = []map[string]any{l4Addr(targetIP, port, appProtocol...)}
		body["addripv6List"] = []map[string]any{emptyIPv6Addr()}
		body["addrdomainList"] = []map[string]any{emptyDomainAddr()}
		body["releaseConfigJson"] = mustJSON(l4Config)
		body["accessConfigJson"] = mustJSON(l4Config)
		body["displayType"] = []string{"2", "3", "4", "5", "6"}
	case "mock":
		l4Config := map[string]any{
			"proxyModel":  "1",
			"addressType": "1",
			"stackType":   "1",
			"config": []map[string]any{{
				"ip":       targetIP,
				"port":     fmt.Sprintf("%d/%d", port, port),
				"protocol": protocol,
				"type":     "ipv4",
			}},
			"loadType": "",
		}
		body["stackType"] = "1"
		body["loadType"] = "1"
		body["addrList"] = []map[string]any{l4Addr(targetIP, port, appProtocol...)}
		body["addripv6List"] = []map[string]any{emptyIPv6Addr()}
		body["addrdomainList"] = []map[string]any{emptyDomainAddr()}
		body["releaseConfigJson"] = mustJSON(l4Config)
		body["accessConfigJson"] = mustJSON(l4Config)
		body["displayType"] = []string{"2", "3", "4", "5", "6"}
	}
	var out map[string]any
	if err := c.postJSON("/identity/appManage/save", body, &out); err != nil {
		return SeedApp{}, err
	}
	app.ID = extractID(out)
	app.Names = app.Name
	app.ResourceID = app.ID
	app.ResourceName = app.Name
	app.ResourceType = 1
	return app, nil
}

func seedAppPort(cfg Config, typ string, index int) int {
	base := cfg.TargetPortStart
	if base <= 0 {
		base = 18080
	}
	appCount := cfg.AppCount
	if appCount <= 0 {
		appCount = 1
	}
	typeOffset := map[string]int{"l4": 0, "l7": 1, "l4_l7": 2}[typ]
	return base + typeOffset*appCount + index
}

func seedAppTargetIP(cfg Config, typ string, index int) string {
	base := firstNonEmpty(strings.TrimSpace(cfg.TargetIP), "192.153.0.33")
	offset := seedAppGlobalIndex(cfg, typ, index)
	ip, err := incrementIPv4(base, offset)
	if err != nil {
		return base
	}
	return ip
}

func seedAppGlobalIndex(cfg Config, typ string, index int) int {
	appCount := cfg.AppCount
	if appCount <= 0 {
		appCount = 1
	}
	typeOffset := map[string]int{"l4": 0, "l7": 1, "l4_l7": 2}[typ]
	return typeOffset*appCount + index
}

func incrementIPv4(base string, offset int) (string, error) {
	ip := net.ParseIP(strings.TrimSpace(base)).To4()
	if ip == nil {
		return "", fmt.Errorf("invalid ipv4 %q", base)
	}
	value := uint32(ip[0])<<24 | uint32(ip[1])<<16 | uint32(ip[2])<<8 | uint32(ip[3])
	value += uint32(offset)
	return fmt.Sprintf("%d.%d.%d.%d", byte(value>>24), byte(value>>16), byte(value>>8), byte(value)), nil
}

func appTypeIDSegment(typ string) string {
	switch typ {
	case "l4":
		return "41"
	case "l7":
		return "71"
	case "l4_l7":
		return "47"
	default:
		return "99"
	}
}

func l4Addr(ip string, port int, protocols ...string) map[string]any {
	parts := strings.Split(ip, ".")
	for len(parts) < 4 {
		parts = append(parts, "0")
	}
	return map[string]any{
		"appAddressStartnew": map[string]any{
			"index":       0,
			"local":       "appAddressStart",
			"ip1":         parts[0],
			"ip2":         parts[1],
			"ip3":         parts[2],
			"ip4":         parts[3],
			"text":        "请填写IP地址",
			"ip1disabled": false,
			"ip2disabled": false,
			"ip3disabled": false,
			"ip4disabled": false,
			"isshow":      false,
		},
		"appAddressEndnew": map[string]any{
			"index":       0,
			"local":       "appAddressEnd",
			"ip1":         "",
			"ip2":         "",
			"ip3":         "",
			"ip4":         "",
			"text":        "",
			"ip1disabled": false,
			"ip2disabled": false,
			"ip3disabled": false,
			"ip4disabled": false,
			"parentindex": 0,
			"isshow":      false,
		},
		"subnetMask":   "",
		"index":        1,
		"appPortstart": fmt.Sprintf("%d", port),
		"appPortend":   fmt.Sprintf("%d", port),
		"appProtocol":  l4AddrProtocols(protocols),
	}
}

// l4AddrProtocols keeps the historic ["http"] default while letting callers
// open the address to more protocols (iperf needs TCP+UDP on its port).
func l4AddrProtocols(protocols []string) []string {
	if len(protocols) == 0 {
		return []string{"http"}
	}
	return append([]string{}, protocols...)
}

func emptyIPv6Addr() map[string]any {
	return map[string]any{
		"appAddressStart":     "",
		"appAddressEnd":       "",
		"subnetMask":          "128",
		"appPortstart":        "",
		"appPortend":          "",
		"appProtocol":         []string{},
		"protocolStackChoose": 1,
		"index":               1,
		"status":              1,
	}
}

func emptyDomainAddr() map[string]any {
	return map[string]any{
		"appPortstart": "",
		"appPortend":   "",
		"domain":       "",
		"appProtocol":  []string{},
		"index":        1,
		"status":       1,
	}
}

func ipConfig(ip string, port int) map[string]any {
	return map[string]any{
		"ip":       ip,
		"port":     fmt.Sprintf("%d", port),
		"protocol": "http",
		"type":     "ipv4",
		"domain":   nil,
		"mask":     nil,
		"ipBlock":  nil,
	}
}

func reverseReleaseConfig(port int, ips ...string) map[string]any {
	config := make([]map[string]any, 0, len(ips))
	for _, ip := range ips {
		config = append(config, ipConfig(ip, port))
	}
	return map[string]any{
		"addressType": "1",
		"stackType":   "1",
		"listenPort":  port,
		"config":      config,
	}
}

func reverseAccessConfig(domain string, port int) map[string]any {
	return map[string]any{
		"addressType": "3",
		"config": []map[string]any{{
			"domain":   domain,
			"port":     fmt.Sprintf("%d", port),
			"protocol": "http",
		}},
		"loadType":        "",
		"loadTypeOptions": " ",
	}
}

func reverseAccessConfigIP(ip string, port int) map[string]any {
	return map[string]any{
		"addressType": "1",
		"stackType":   "1",
		"config": []map[string]any{{
			"ip":       ip,
			"port":     fmt.Sprintf("%d", port),
			"protocol": "http",
			"type":     "ipv4",
			"domain":   nil,
		}},
		"loadType":        "",
		"loadTypeOptions": " ",
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func (c *Client) BindAppAccount(cfg Config, user SeedUser, app SeedApp) (SeedBinding, error) {
	if user.ID == "" || app.ID == "" {
		return SeedBinding{}, errors.New("user_id and app_id are required")
	}
	body := map[string]any{
		"userId":   user.ID,
		"appId":    app.ID,
		"username": cfg.AppAccountUsername,
		"password": cfg.AppAccountPassword,
	}
	var out map[string]any
	if err := c.postJSON("/identity/appuserinfo/save", body, &out); err != nil {
		return SeedBinding{}, err
	}
	return SeedBinding{UserID: user.ID, AppID: app.ID, Username: cfg.AppAccountUsername}, nil
}

func (c *Client) AuthorizeUsersToApps(cfg Config, users []SeedUser, apps []SeedApp) (SeedAuth, error) {
	if len(users) == 0 || len(apps) == 0 {
		return SeedAuth{}, errors.New("users and apps are required")
	}
	subjects := make([]map[string]any, 0, len(users))
	for _, user := range users {
		if user.ID == "" {
			return SeedAuth{}, fmt.Errorf("user %s missing id", user.Username)
		}
		subjects = append(subjects, map[string]any{
			"userId":   user.ID,
			"username": user.Username,
			"nickname": firstNonEmpty(user.Nickname, user.Username),
		})
	}
	objects, err := buildAuthObjects(apps)
	if err != nil {
		return SeedAuth{}, err
	}
	operateCode := randomOperateCode()
	body := map[string]any{
		"operateCode":    operateCode,
		"authorizedType": 0,
		"validStart":     cfg.AuthValidStart,
		"validEnd":       cfg.AuthValidEnd,
		"subjects":       subjects,
		"objects":        objects,
	}
	var out map[string]any
	if err := c.postJSON("/decision/v1/authorizedUser/addAuth", body, &out); err != nil {
		return SeedAuth{}, err
	}
	return SeedAuth{
		OperateCode: operateCode,
		UserCount:   len(users),
		AppCount:    len(apps),
		ValidStart:  cfg.AuthValidStart,
		ValidEnd:    cfg.AuthValidEnd,
	}, nil
}

func (c *Client) AuthorizeUserGroupToApps(cfg Config, group SeedUserGroup, apps []SeedApp) (SeedAuth, error) {
	if group.ID == "" || len(apps) == 0 {
		return SeedAuth{}, errors.New("user group and apps are required")
	}
	objects, err := buildAuthObjects(apps)
	if err != nil {
		return SeedAuth{}, err
	}
	operateCode := randomOperateCode()
	body := map[string]any{
		"operateCode":    operateCode,
		"authorizedType": 0,
		"validStart":     cfg.AuthValidStart,
		"validEnd":       cfg.AuthValidEnd,
		"subjects": []map[string]any{{
			"groupId":    group.ID,
			"groupName":  group.Name,
			"groupDesc":  firstNonEmpty(group.Desc, group.Name),
			"groupIdStr": group.ID,
			"deptId":     "0",
			"status":     "0",
			"delFlag":    "0",
		}},
		"objects": objects,
	}
	var out map[string]any
	if err := c.postJSON("/decision/v1/authorizedUserGroup/addAuth", body, &out); err != nil {
		return SeedAuth{}, err
	}
	return SeedAuth{
		OperateCode: operateCode,
		UserCount:   0,
		AppCount:    len(apps),
		ValidStart:  cfg.AuthValidStart,
		ValidEnd:    cfg.AuthValidEnd,
	}, nil
}

func buildAuthObjects(apps []SeedApp) ([]map[string]any, error) {
	objects := make([]map[string]any, 0, len(apps))
	for _, app := range apps {
		id := firstNonEmpty(app.ResourceID, app.ID)
		if id == "" {
			return nil, fmt.Errorf("app %s missing id", app.Name)
		}
		name := firstNonEmpty(app.ResourceName, app.Name)
		objects = append(objects, map[string]any{
			"id":           id,
			"names":        firstNonEmpty(app.Names, name),
			"resourceId":   id,
			"resourceName": name,
			"resourceType": nonZeroInt(app.ResourceType, 1),
		})
	}
	return objects, nil
}

func (c *Client) ListUserGroups(name string) ([]SeedUserGroup, error) {
	values := url.Values{}
	if strings.TrimSpace(name) != "" {
		values.Set("groupName", strings.TrimSpace(name))
	}
	values.Set("allData", "true")
	var out map[string]any
	if err := c.getJSON("/identity/businessusergroup/list?"+values.Encode(), &out); err != nil {
		return nil, err
	}
	rows := extractRows(out)
	groups := make([]SeedUserGroup, 0, len(rows))
	for _, row := range rows {
		groups = append(groups, SeedUserGroup{
			ID:   firstNonEmpty(stringPath(row, "groupId"), stringPath(row, "id")),
			Name: firstNonEmpty(stringPath(row, "groupName"), stringPath(row, "name")),
			Desc: firstNonEmpty(stringPath(row, "groupDesc"), stringPath(row, "desc")),
		})
	}
	return groups, nil
}

func (c *Client) ListApps(name string) ([]SeedApp, error) {
	values := url.Values{}
	for _, key := range []string{"current", "size", "names", "accessAddressIp", "accessAddressPort", "releaseAddressIp", "releaseAddressPort", "proxyModel", "id", "descriptions", "centerId", "releaseStatus", "displayType", "startTime", "endTime", "groupId", "listenPort", "templateMark", "labelId", "source"} {
		values.Set(key, "")
	}
	values.Set("current", "1")
	values.Set("size", "10000")
	values.Set("names", strings.TrimSpace(name))
	values.Set("allData", "true")
	var out map[string]any
	if err := c.getJSON("/identity/appManage/page?"+values.Encode(), &out); err != nil {
		return nil, err
	}
	rows := extractRows(out)
	apps := make([]SeedApp, 0, len(rows))
	for _, row := range rows {
		port, target := appPortAndTargetFromRow(row)
		apps = append(apps, SeedApp{
			ID:        firstNonEmpty(stringPath(row, "id"), stringPath(row, "appId"), stringPath(row, "resourceId")),
			Name:      firstNonEmpty(stringPath(row, "names"), stringPath(row, "name"), stringPath(row, "resourceName")),
			Names:     stringPath(row, "names"),
			CustomID:  stringPath(row, "customId"),
			Principal: stringPath(row, "principal"),
			Port:      port,
			Target:    target,
		})
	}
	return apps, nil
}

func appPortAndTargetFromRow(row map[string]any) (int, string) {
	target := ""
	for _, key := range []string{"accessConfigJson", "releaseConfigJson"} {
		raw := strings.TrimSpace(stringPath(row, key))
		if raw == "" {
			continue
		}
		var cfg struct {
			Config []struct {
				IP   string `json:"ip"`
				Port any    `json:"port"`
			} `json:"config"`
		}
		if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
			continue
		}
		for _, item := range cfg.Config {
			if target == "" {
				target = strings.TrimSpace(item.IP)
			}
			portText := strings.TrimSpace(fmt.Sprintf("%v", item.Port))
			if portText == "" || portText == "<nil>" {
				continue
			}
			first := strings.Split(portText, "/")[0]
			if n, err := strconv.Atoi(strings.TrimSpace(first)); err == nil && n > 0 {
				return n, target
			}
		}
	}
	if raw := strings.TrimSpace(stringPath(row, "listenPort")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			return n, target
		}
	}
	return 0, target
}

func (c *Client) ListUsers(username string) ([]SeedUser, error) {
	values := url.Values{}
	for _, key := range []string{"current", "size", "deptId", "username", "nickname", "status", "email", "mobile", "freezeStatus", "createTimeStart", "createTimeEnd", "source"} {
		values.Set(key, "")
	}
	values.Set("current", "1")
	values.Set("size", "10000")
	values.Set("username", strings.TrimSpace(username))
	values.Set("allData", "true")
	var out map[string]any
	if err := c.getJSON("/identity/businessuser/page?"+values.Encode(), &out); err != nil {
		return nil, err
	}
	rows := extractRows(out)
	users := make([]SeedUser, 0, len(rows))
	for _, row := range rows {
		users = append(users, SeedUser{
			ID:       firstNonEmpty(stringPath(row, "userId"), stringPath(row, "id")),
			Username: firstNonEmpty(stringPath(row, "username"), stringPath(row, "name")),
			Nickname: stringPath(row, "nickname"),
			Email:    stringPath(row, "email"),
			Mobile:   stringPath(row, "mobile"),
		})
	}
	return users, nil
}

func (c *Client) ListVirtualIPsByUsername(username string) ([]SeedVirtualIP, error) {
	values := url.Values{}
	for _, key := range []string{"vip4", "vip6", "devFp", "userName", "current", "size"} {
		values.Set(key, "")
	}
	values.Set("userName", strings.TrimSpace(username))
	values.Set("current", "1")
	values.Set("size", "10000")
	var out map[string]any
	if err := c.getJSON("/admin/virtualip/list?"+values.Encode(), &out); err != nil {
		return nil, err
	}
	rows := extractRows(out)
	ips := make([]SeedVirtualIP, 0, len(rows))
	for _, row := range rows {
		ips = append(ips, SeedVirtualIP{
			VIP:  firstNonEmpty(stringPath(row, "vip"), stringPath(row, "vip4")),
			VIP6: stringPath(row, "vip6"),
		})
	}
	return ips, nil
}

func (c *Client) ReleaseVirtualIP(ip SeedVirtualIP) error {
	body := map[string]any{"vip": nil, "vip6": nil}
	if strings.TrimSpace(ip.VIP) != "" {
		body["vip"] = strings.TrimSpace(ip.VIP)
	}
	if strings.TrimSpace(ip.VIP6) != "" {
		body["vip6"] = strings.TrimSpace(ip.VIP6)
	}
	var out map[string]any
	return c.postJSON("/admin/virtualip/release", body, &out)
}

func (c *Client) ListDevices(username, devFp string) ([]SeedDevice, error) {
	values := url.Values{}
	for _, key := range []string{"deviceType", "groupId", "devType", "healthState", "frozenState", "devName", "username", "devFp", "current", "size"} {
		values.Set(key, "")
	}
	values.Set("deviceType", "1")
	values.Set("current", "1")
	values.Set("size", "10000")
	if strings.TrimSpace(username) != "" {
		values.Set("username", strings.TrimSpace(username))
	}
	if strings.TrimSpace(devFp) != "" {
		values.Set("devFp", strings.TrimSpace(devFp))
	}
	var out map[string]any
	if err := c.getJSON("/identity/device/deviceList?"+values.Encode(), &out); err != nil {
		return nil, err
	}
	rows := extractRows(out)
	devices := make([]SeedDevice, 0, len(rows))
	for _, row := range rows {
		devices = append(devices, SeedDevice{
			ID:       firstNonEmpty(stringPath(row, "id"), stringPath(row, "deviceId"), stringPath(row, "devId")),
			Username: firstNonEmpty(stringPath(row, "username"), stringPath(row, "userName"), stringPath(row, "user.username")),
			DevFp:    firstNonEmpty(stringPath(row, "devFp"), stringPath(row, "devFP"), stringPath(row, "fingerprint")),
			DevName:  firstNonEmpty(stringPath(row, "devName"), stringPath(row, "deviceName")),
		})
	}
	return devices, nil
}

func (c *Client) postJSON(path string, body any, out any) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest(http.MethodPost, c.cfg.AdminBaseURL+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if err := c.do(req, out); err != nil {
		return err
	}
	if m, ok := out.(*map[string]any); ok {
		if err := checkBusinessResponse(*m); err != nil {
			return err
		}
	}
	return nil
}

func (c *Client) postForm(path string, values url.Values, out any) error {
	req, err := http.NewRequest(http.MethodPost, c.cfg.AdminBaseURL+path, strings.NewReader(values.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if err := c.do(req, out); err != nil {
		return err
	}
	if m, ok := out.(*map[string]any); ok {
		if err := checkBusinessResponse(*m); err != nil {
			return err
		}
	}
	return nil
}

func (c *Client) getJSON(path string, out any) error {
	req, err := http.NewRequest(http.MethodGet, c.cfg.AdminBaseURL+path, nil)
	if err != nil {
		return err
	}
	if err := c.do(req, out); err != nil {
		return err
	}
	if m, ok := out.(*map[string]any); ok {
		if err := checkBusinessResponse(*m); err != nil {
			return err
		}
	}
	return nil
}

func (c *Client) do(req *http.Request, out any) error {
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if strings.TrimSpace(c.cookie) != "" {
		req.Header.Set("Cookie", c.cookie)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	if out != nil && len(bytes.TrimSpace(b)) > 0 {
		if err := json.Unmarshal(b, out); err != nil {
			return err
		}
	}
	return nil
}

func checkBusinessResponse(out map[string]any) error {
	raw, ok := out["code"]
	if !ok {
		return nil
	}
	code := strings.TrimSpace(fmt.Sprintf("%v", raw))
	if code == "" || code == "0" || strings.EqualFold(code, "OK") {
		return nil
	}
	msg := strings.TrimSpace(fmt.Sprintf("%v", out["msg"]))
	if msg == "" || msg == "<nil>" {
		msg = strings.TrimSpace(fmt.Sprintf("%v", out["message"]))
	}
	return fmt.Errorf("business code=%s msg=%s", code, msg)
}

func writeOutputs(dir string, summary Summary) error {
	summary.OutputFiles = []string{
		"summary.json",
		"seed_users.csv",
		"seed_users_assets.csv",
		"seed_users.jsonl",
		"seed_apps.jsonl",
		"seed_bindings.jsonl",
		"seed_authorizations.jsonl",
	}
	if err := writeJSON(filepath.Join(dir, "summary.json"), redactSummaryForOutput(summary)); err != nil {
		return err
	}
	if err := writeJSONLines(filepath.Join(dir, "seed_users.jsonl"), summary.Users); err != nil {
		return err
	}
	if err := writeJSONLines(filepath.Join(dir, "seed_apps.jsonl"), summary.Apps); err != nil {
		return err
	}
	if err := writeJSONLines(filepath.Join(dir, "seed_bindings.jsonl"), summary.Bindings); err != nil {
		return err
	}
	if err := writeJSONLines(filepath.Join(dir, "seed_authorizations.jsonl"), summary.Auths); err != nil {
		return err
	}
	if err := writeControlUsersCSV(filepath.Join(dir, "seed_users.csv"), summary); err != nil {
		return err
	}
	return writeAssetUsersCSV(filepath.Join(dir, "seed_users_assets.csv"), summary.Users)
}

func redactSummaryForOutput(summary Summary) Summary {
	out := summary
	out.Config.AdminPassword = redactSecret(out.Config.AdminPassword)
	out.Config.AccessToken = redactSecret(out.Config.AccessToken)
	out.Config.Cookie = redactSecret(out.Config.Cookie)
	out.Config.AppAccountPassword = redactSecret(out.Config.AppAccountPassword)
	return out
}

func redactSecret(value string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	return "[REDACTED]"
}

func writeJSON(path string, value any) error {
	b, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, b, 0o644)
}

// writeFileAtomic writes via a temp file + rename so a concurrent reader (the
// Agent polls summary.json/live_summary.json while this process is running)
// never observes a truncated or partially-written file.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.tmp-%d", filepath.Base(path), time.Now().UnixNano()))
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	// Windows does not reliably replace an existing destination with Rename.
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err != nil {
		if writeErr := os.WriteFile(path, data, perm); writeErr == nil {
			_ = os.Remove(tmp)
			return nil
		}
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func writeJSONLines[T any](path string, values []T) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	enc := json.NewEncoder(f)
	for _, value := range values {
		if err := enc.Encode(value); err != nil {
			return err
		}
	}
	return nil
}

func writeAssetUsersCSV(path string, users []SeedUser) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := csv.NewWriter(f)
	defer w.Flush()
	_ = w.Write([]string{"user_id", "username", "nickname", "email", "mobile", "dev_id", "mac"})
	for _, u := range users {
		_ = w.Write([]string{u.ID, u.Username, u.Nickname, u.Email, u.Mobile, u.DevID, u.Mac})
	}
	return w.Error()
}

func writeControlUsersCSV(path string, summary Summary) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := csv.NewWriter(f)
	defer w.Flush()
	headers := []string{
		"username",
		"ipPrivate",
		"NginxIP",
		"acePort",
		"ipPublic",
		"agentVersion",
		"devId",
		"osVersion",
		"osName",
		"os",
		"devType",
		"devName",
		"brand",
		"isRoot",
		"mac",
		"authType",
		"isSecondAuth",
		"code",
		"cpuArchitecture",
		"brandName",
		"brandModel",
		"osTypeDetails",
	}
	if err := w.Write(headers); err != nil {
		return err
	}
	for i, u := range summary.Users {
		row := []string{
			u.Username,
			fmt.Sprintf("172.16.%d.%d", i/240, 10+i%240),
			"",
			"",
			"1.203.158.118",
			"V6.2.6_1",
			firstNonEmpty(u.DevID, fmt.Sprintf("seed-%s-%d", u.Username, i+1)),
			"Windows 11 专业版",
			"Windows",
			"windows",
			"1",
			fmt.Sprintf("seed-%03d", i+1),
			"Windows 11 专业版",
			"0",
			firstNonEmpty(u.Mac, fmt.Sprintf("02:00:00:00:%02x:%02x", (i>>8)&0xff, i&0xff)),
			"password",
			"false",
			summary.Config.UserPassword,
			"amd64",
			"Windows",
			"Windows",
			"Windows",
		}
		if err := w.Write(row); err != nil {
			return err
		}
	}
	return w.Error()
}

func extractID(m map[string]any) string {
	for _, path := range []string{"data.id", "data.groupId", "data.userId", "data.appId", "data", "id", "groupId", "userId", "appId"} {
		if v := stringPath(m, path); v != "" {
			return v
		}
	}
	return ""
}

func extractRows(m map[string]any) []map[string]any {
	for _, path := range []string{"data.records", "data.list", "data.rows", "data.data.records", "data.data.list", "data.data.rows", "records", "list", "rows", "data"} {
		if rows := arrayPath(m, path); len(rows) > 0 {
			return rows
		}
	}
	return nil
}

func arrayPath(m map[string]any, path string) []map[string]any {
	var cur any = m
	for _, part := range strings.Split(path, ".") {
		next, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = next[part]
	}
	raw, ok := cur.([]any)
	if !ok {
		return nil
	}
	rows := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		if row, ok := item.(map[string]any); ok {
			rows = append(rows, row)
		}
	}
	return rows
}

func stringPath(m map[string]any, path string) string {
	var cur any = m
	for _, part := range strings.Split(path, ".") {
		next, ok := cur.(map[string]any)
		if !ok {
			return ""
		}
		cur = next[part]
	}
	switch v := cur.(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return fmt.Sprintf("%.0f", v)
	default:
		return ""
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func mapKeys(m map[string]any) string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

func compactJSON(v any, limit int) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprintf("%v", v)
	}
	text := string(b)
	if limit > 0 && len(text) > limit {
		return text[:limit] + "...(truncated)"
	}
	return text
}

func nonZeroInt(value, fallback int) int {
	if value == 0 {
		return fallback
	}
	return value
}

func randomOperateCode() string {
	const alphabet = "0123456789abcdef"
	r := rand.New(rand.NewSource(time.Now().UnixNano()))
	b := make([]byte, 32)
	for i := range b {
		b[i] = alphabet[r.Intn(len(alphabet))]
	}
	return string(b)
}

func defaultString(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return strings.TrimSpace(value)
}
