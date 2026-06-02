$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$workdir = $PSScriptRoot
$goExe = "D:\Program Files\Go\bin\go.exe"
$mainGo = ".\cmd\quic-loader\main.go"

function C([int[]]$codes) { return -join ($codes | ForEach-Object { [char]$_ }) }
function S($v) { return ([string]$v).Trim() }

function New-Label($text, $x, $y, $w = 150, $h = 22) {
  $lbl = New-Object System.Windows.Forms.Label
  $lbl.Text = $text
  $lbl.Location = New-Object System.Drawing.Point($x, $y)
  $lbl.Size = New-Object System.Drawing.Size($w, $h)
  return $lbl
}

function New-TextBox($text, $x, $y, $w = 250, $h = 24) {
  $tb = New-Object System.Windows.Forms.TextBox
  $tb.Text = $text
  $tb.Location = New-Object System.Drawing.Point($x, $y)
  $tb.Size = New-Object System.Drawing.Size($w, $h)
  return $tb
}

function New-Combo($items, $selected, $x, $y, $w = 180, $h = 24) {
  $cb = New-Object System.Windows.Forms.ComboBox
  $cb.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
  $cb.Location = New-Object System.Drawing.Point($x, $y)
  $cb.Size = New-Object System.Drawing.Size($w, $h)
  [void]$cb.Items.AddRange($items)
  $cb.SelectedItem = $selected
  return $cb
}

function Open-FileDialog {
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Filter = "JSON/CSV|*.json;*.csv|All files|*.*"
  $dlg.Multiselect = $false
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    return $dlg.FileName
  }
  return $null
}

function Open-SummaryDialog {
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Filter = "summary.json|summary.json|JSON|*.json|All files|*.*"
  $dlg.Multiselect = $false
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    return $dlg.FileName
  }
  return $null
}

function Open-SaveScenarioDialog {
  $dlg = New-Object System.Windows.Forms.SaveFileDialog
  $dlg.Filter = "JSON|*.json|All files|*.*"
  $dlg.FileName = "quic-scenario.custom.json"
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    return $dlg.FileName
  }
  return $null
}

function Build-Args([string[]]$arr) {
  $quoted = @()
  foreach ($a in $arr) {
    $v = [string]$a
    $v = $v -replace '"', '\"'
    $quoted += '"' + $v + '"'
  }
  return ($quoted -join ' ')
}

$Zh = @{
  lang = C @(0x4E2D,0x6587)
  title = "QUIC $(C @(0x538B,0x6D4B,0x5DE5,0x5177))"
  tab_exec = C @(0x6267,0x884C,0x53C2,0x6570)
  tab_design = C @(0x63A5,0x53E3,0x7F16,0x6392)
  language = C @(0x8BED,0x8A00)
  host = "$(C @(0x670D,0x52A1)) IP"
  port = C @(0x7AEF,0x53E3)
  csv = "CSV $(C @(0x6587,0x4EF6))"
  scenario_file = "$(C @(0x573A,0x666F)) JSON"
  browse = C @(0x9009,0x62E9)
  public_key = "Public Key"
  duration = C @(0x65F6,0x957F)
  concurrency = C @(0x5E76,0x53D1,0x6570)
  timeout = C @(0x8D85,0x65F6)
  mode = C @(0x6A21,0x5F0F)
  scenario = C @(0x573A,0x666F)
  scenario_ref = C @(0x573A,0x666F,0x5F15,0x7528)
  ap_rps = "AccessPolicy RPS"
  username = "$(C @(0x7528,0x6237,0x540D))($(C @(0x53EF,0x9009)))"
  pre_target = "Precheck $(C @(0x76EE,0x6807))"
  pre_conc = "Precheck $(C @(0x5E76,0x53D1))"
  skip_tls = "$(C @(0x8DF3,0x8FC7)) TLS $(C @(0x6821,0x9A8C))"
  enable_precheck = "$(C @(0x542F,0x7528)) Precheck"
  tip_host = C @(0x538B,0x6D4B,0x670D,0x52A1,0x5668,0x49,0x50)
  tip_port = C @(0x538B,0x6D4B,0x670D,0x52A1,0x5668,0x7AEF,0x53E3,0xFF0C,0x9ED8,0x8BA4,0x36,0x30,0x30,0x30,0x31)
  tip_csv = C @(0x7528,0x6237,0x8D26,0x53F7,0x6570,0x636E,0x6587,0x4EF6,0xFF0C,0x7528,0x4E8E,0x5FAA,0x73AF,0x53D1,0x538B)
  tip_scenario_file = C @(0x573A,0x666F,0x7F16,0x6392,0x6587,0x4EF6,0xFF0C,0x53EF,0x914D,0x7F6E,0x9636,0x6BB5,0x3001,0x6B65,0x9AA4,0x4E0E,0x53D8,0x91CF,0x63D0,0x53D6)
  tip_duration = C @(0x5355,0x8F6E,0x538B,0x6D4B,0x65F6,0x957F,0xFF0C,0x4F8B,0x5982,0x20,0x36,0x30,0x73)
  tip_concurrency = C @(0x538B,0x6D4B,0x5E76,0x53D1,0x6570,0xFF08,0x865A,0x62DF,0x5E76,0x53D1,0x7528,0x6237,0x6570,0xFF09)
  tip_timeout = C @(0x5355,0x4E2A,0x8BF7,0x6C42,0x8D85,0x65F6,0x65F6,0x95F4,0xFF0C,0x4F8B,0x5982,0x20,0x31,0x30,0x73)
  tip_mode = C @(0x8FDE,0x63A5,0x590D,0x7528,0x6216,0x6BCF,0x6B65,0x65B0,0x5EFA,0x8FDE,0x63A5)
  tip_scenario = C @(0x5185,0x7F6E,0x573A,0x666F,0x7C7B,0x578B,0xFF0C,0x53EF,0x4E0E,0x573A,0x666F,0x6587,0x4EF6,0x914D,0x5408)
  tip_scenario_ref = C @(0x6267,0x884C,0x65F6,0x4F18,0x5148,0x4F7F,0x7528,0x7684,0x573A,0x666F,0x540D,0xFF0C,0x6765,0x81EA,0x573A,0x666F,0x6587,0x4EF6,0x914D,0x7F6E)
  tip_ap_rps = C @(0x5BF9,0x20,0x72,0x61,0x74,0x65,0x4C,0x69,0x6D,0x69,0x74,0x65,0x64,0x20,0x6B65,0x9AA4,0x7684,0x5168,0x5C40,0x9650,0x901F,0xFF0C,0x30,0x20,0x8868,0x793A,0x4E0D,0x9650,0x5236)
  tip_pre_target = C @(0x9884,0x68C0,0x6700,0x591A,0x7B5B,0x51FA,0x591A,0x5C11,0x4E2A,0x53EF,0x7528,0x8D26,0x53F7,0x8FDB,0x5165,0x6B63,0x5F0F,0x538B,0x6D4B)
  tip_pre_conc = C @(0x9884,0x68C0,0x9636,0x6BB5,0x7684,0x5E76,0x53D1,0x6821,0x9A8C,0x7EBF,0x7A0B,0x6570)
  tip_skip_tls = C @(0x8DF3,0x8FC7,0x8BC1,0x4E66,0x6821,0x9A8C,0xFF0C,0x9002,0x5408,0x6D4B,0x8BD5,0x73AF,0x5883,0x81EA,0x7B7E,0x8BC1,0x4E66)
  tip_enable_precheck = C @(0x5728,0x538B,0x6D4B,0x524D,0x5148,0x7528,0x20,0x61,0x75,0x74,0x68,0x49,0x6E,0x66,0x6F,0x20,0x9884,0x7B5B,0x7528,0x6237,0x53EF,0x7528,0x6027)
  tip_remote_mode = C @(0x542F,0x7528,0x540E,0x5728,0x20,0x4C,0x69,0x6E,0x75,0x78,0x20,0x538B,0x6D4B,0x673A,0x4E0A,0x6267,0x884C,0x4EFB,0x52A1)
  tip_remote_url = C @(0x8FDC,0x7A0B,0x4EE3,0x7406,0x5730,0x5740,0xFF0C,0x4F8B,0x5982,0x20,0x68,0x74,0x74,0x70,0x3A,0x2F,0x2F,0x31,0x39,0x32,0x2E,0x31,0x36,0x38,0x2E,0x31,0x2E,0x31,0x30,0x3A,0x31,0x38,0x30,0x38,0x30)
  tip_pull_interval = C @(0x4ECE,0x8FDC,0x7A0B,0x7AEF,0x62C9,0x53D6,0x5B9E,0x65F6,0x538B,0x6D4B,0x6307,0x6807,0x7684,0x95F4,0x9694)
  run = C @(0x5F00,0x59CB,0x538B,0x6D4B)
  stop_local = C @(0x505C,0x6B62,0x672C,0x5730)
  open = C @(0x6253,0x5F00,0x7ED3,0x679C)
  import = C @(0x5BFC,0x5165,0x7ED3,0x679C)
  remote_list = C @(0x8FDC,0x7A0B,0x4EFB,0x52A1)
  remote_stop = C @(0x505C,0x6B62,0x4EFB,0x52A1)
  scenario_design = C @(0x63A5,0x53E3,0x7F16,0x6392)
  scenario_hint = C @(0x6B65,0x9AA4,0x28,0x63A5,0x53E3,0x29,0x5217,0x8868,0x7EC4,0x6210,0x573A,0x666F,0xFF0C,0x53EF,0x5728,0x201C,0x63A5,0x53E3,0x7F16,0x6392,0x201D,0x4E2D,0x8BBE,0x7F6E,0x987A,0x5E8F,0x4E0E,0x53D8,0x91CF,0x4F9D,0x8D56)
  design_save = C @(0x4FDD,0x5B58,0x7F16,0x6392)
  design_add_phase = C @(0x65B0,0x589E,0x9636,0x6BB5)
  design_del_phase = C @(0x5220,0x9664,0x9636,0x6BB5)
  design_add_step = C @(0x65B0,0x589E,0x63A5,0x53E3)
  design_del_step = C @(0x5220,0x9664,0x63A5,0x53E3)
  design_up_step = C @(0x4E0A,0x79FB,0x63A5,0x53E3)
  design_down_step = C @(0x4E0B,0x79FB,0x63A5,0x53E3)
  local_stopped = C @(0x672C,0x5730,0x538B,0x6D4B,0x5DF2,0x505C,0x6B62)
  remote_mode = C @(0x8FDC,0x7A0B,0x6A21,0x5F0F)
  remote_url = C @(0x8FDC,0x7A0B,0x5730,0x5740)
  pull_interval = C @(0x62C9,0x53D6,0x9891,0x7387)
  pull_5s = "5s"
  pull_10s = "10s"
  last_none = "$(C @(0x6700,0x8FD1,0x8F93,0x51FA)):($(C @(0x65E0)))"
  no_result = "$(C @(0x8FD8,0x6CA1,0x6709,0x8FD0,0x884C,0x7ED3,0x679C))."
  folder_not_found = "$(C @(0x7ED3,0x679C,0x76EE,0x5F55,0x4E0D,0x5B58,0x5728)): {0}"
  starting = "$(C @(0x5F00,0x59CB,0x6267,0x884C))..."
  go_not_found = "$(C @(0x672A,0x627E,0x5230)) Go: {0}"
  main_not_found = "$(C @(0x672A,0x627E,0x5230)) Main: {0}"
  last_output = "$(C @(0x6700,0x8FD1,0x8F93,0x51FA)): {0}"
  done_log = "$(C @(0x6267,0x884C,0x5B8C,0x6210)), $(C @(0x7ED3,0x679C,0x76EE,0x5F55)): {0}"
  done_msg = "$(C @(0x538B,0x6D4B,0x6267,0x884C,0x5B8C,0x6210))."
  done_title = C @(0x5B8C,0x6210)
  fail_log = "$(C @(0x6267,0x884C,0x5931,0x8D25)), ExitCode={0}"
  fail_msg = "$(C @(0x6267,0x884C,0x5931,0x8D25)), $(C @(0x8BF7,0x67E5,0x770B,0x65E5,0x5FD7))."
  fail_title = C @(0x5931,0x8D25)
  err_title = C @(0x9519,0x8BEF)
  info_title = C @(0x63D0,0x793A)
  popup_run_fail = "$(C @(0x6267,0x884C,0x5931,0x8D25)), $(C @(0x8BF7,0x67E5,0x770B,0x4E0B,0x65B9,0x65E5,0x5FD7))."
  cmd_line = "$(C @(0x6267,0x884C,0x547D,0x4EE4)): {0}"
  imported_log = "$(C @(0x5DF2,0x5BFC,0x5165,0x7ED3,0x679C)): {0}"
  scenario_saved = "$(C @(0x573A,0x666F,0x5DF2,0x4FDD,0x5B58)): {0}"
  remote_job_started = "$(C @(0x8FDC,0x7A0B,0x4EFB,0x52A1,0x5DF2,0x542F,0x52A8)): {0}"
  remote_start_fail = "$(C @(0x8FDC,0x7A0B,0x542F,0x52A8,0x5931,0x8D25)): {0}"
  remote_status_fail = "$(C @(0x8FDC,0x7A0B,0x72B6,0x6001,0x83B7,0x53D6,0x5931,0x8D25)): {0}"
  remote_no_open = C @(0x8FDC,0x7A0B,0x6A21,0x5F0F,0x4E0B,0x8BF7,0x5728,0x538B,0x6D4B,0x673A,0x4E0A,0x6253,0x5F00,0x8F93,0x51FA,0x76EE,0x5F55)
  remote_no_job = C @(0x5F53,0x524D,0x65E0,0x8FDC,0x7A0B,0x4EFB,0x52A1)
  remote_stopped = "$(C @(0x8FDC,0x7A0B,0x4EFB,0x52A1,0x5DF2,0x505C,0x6B62)): {0}"
  remote_list_fail = "$(C @(0x83B7,0x53D6,0x8FDC,0x7A0B,0x4EFB,0x52A1,0x5931,0x8D25)): {0}"
  remote_attached = "$(C @(0x5DF2,0x9644,0x7740,0x8FDC,0x7A0B,0x4EFB,0x52A1)): {0}"
  scenario_editor_title = C @(0x573A,0x666F,0x914D,0x7F6E,0x7F16,0x8F91,0x5668)
  scenarios_label = C @(0x573A,0x666F)
  interfaces_label = C @(0x63A5,0x53E3,0x5E93)
  phases_label = "Phases"
  steps_label = C @(0x63A5,0x53E3,0x5E93)
  preview_refresh = C @(0x5237,0x65B0,0x9884,0x89C8)
  preview_phases = C @(0x9636,0x6BB5,0x9884,0x89C8)
  preview_steps = C @(0x63A5,0x53E3,0x9884,0x89C8)
  add = C @(0x65B0,0x589E)
  delete = C @(0x5220,0x9664)
  up = C @(0x4E0A,0x79FB)
  down = C @(0x4E0B,0x79FB)
  save = C @(0x4FDD,0x5B58)
  cancel = C @(0x53D6,0x6D88)
  load = C @(0x52A0,0x8F7D)
  step_col_name = C @(0x63A5,0x53E3,0x540D)
  step_col_builtin = "builtin"
  step_col_method = "method"
  step_col_path = "path"
  step_col_rate = "rateLimited"
  step_col_success_codes = "successCodes(,)"
  step_col_extract = "extract(json)"
  step_col_headers = "headers(json)"
  step_col_body = "body(json)"
  step_col_continue = "continueOnFailure"
  step_col_skip = "skipBusinessCodeCheck"
  phase_col_name = C @(0x9636,0x6BB5,0x540D)
  phase_col_duration = C @(0x65F6,0x957F)
  phase_col_concurrency = C @(0x5E76,0x53D1)
  phase_col_rps = "accessPolicyRps"
  phase_col_scenario_ref = C @(0x573A,0x666F)
  scenario_col_name = C @(0x573A,0x666F,0x540D)
  scenario_col_order = C @(0x63A5,0x53E3,0x987A,0x5E8F,0x28,0x9017,0x53F7,0x5206,0x9694,0x29)
  editor_parse_error = "$(C @(0x89E3,0x6790,0x5931,0x8D25)): {0}"
  dep_check_title = C @(0x4F9D,0x8D56,0x68C0,0x67E5)
  dep_check_warn = C @(0x53D1,0x73B0,0x53D8,0x91CF,0x4F9D,0x8D56,0x98CE,0x9669,0xFF1A)
  dep_check_continue = C @(0x4ECD,0x7136,0x4FDD,0x5B58,0x5417,0xFF1F)
  dep_check_ok = C @(0x672A,0x53D1,0x73B0,0x53D8,0x91CF,0x4F9D,0x8D56,0x95EE,0x9898)
  dep_check_btn = C @(0x68C0,0x67E5,0x4F9D,0x8D56)
  scenario_ref_auto = C @(0x81EA,0x52A8,0x9009,0x62E9)
  metrics_title = C @(0x6027,0x80FD,0x6307,0x6807)
  metrics_empty = C @(0x6682,0x65E0,0x7ED3,0x679C)
  metrics_fail = "$(C @(0x8BFB,0x53D6,0x6027,0x80FD,0x6307,0x6807,0x5931,0x8D25)): {0}"
  row_overall = C @(0x603B,0x4F53)
  col_label = "Label"
  col_samples = C @(0x6837,0x672C,0x6570)
  col_success = C @(0x6210,0x529F)
  col_fail = C @(0x5931,0x8D25)
  col_avg = C @(0x5E73,0x5747,0x503C,0x28,0x6BEB,0x79D2,0x29)
  col_min = C @(0x6700,0x5C0F,0x503C,0x28,0x6BEB,0x79D2,0x29)
  col_max = C @(0x6700,0x5927,0x503C,0x28,0x6BEB,0x79D2,0x29)
  col_std = C @(0x6807,0x51C6,0x504F,0x5DEE)
  col_error = C @(0x5F02,0x5E38,0x7387)
  col_tps = "TPS(RPS)"
  col_p95 = "P95(ms)"
  col_p99 = "P99(ms)"
  mode_reuse = C @(0x8FDE,0x63A5,0x590D,0x7528)
  mode_new = C @(0x65B0,0x5EFA,0x8FDE,0x63A5)
  scenario_full = C @(0x5B8C,0x6574,0x94FE,0x8DEF)
  scenario_auth = C @(0x8BA4,0x8BC1,0x94FE,0x8DEF)
}

$En = @{
  lang = "English"
  title = "QUIC Loader GUI"
  tab_exec = "Execution"
  tab_design = "Step Design"
  language = "Language"
  host = "Host"
  port = "Port"
  csv = "CSV File"
  scenario_file = "Scenario JSON"
  browse = "Browse"
  public_key = "Public Key"
  duration = "Duration"
  concurrency = "Concurrency"
  timeout = "Timeout"
  mode = "Mode"
  scenario = "Scenario"
  scenario_ref = "Scenario Ref"
  ap_rps = "AccessPolicy RPS"
  username = "Username (optional)"
  pre_target = "Precheck Target"
  pre_conc = "Precheck Concurrency"
  skip_tls = "Skip TLS verify"
  enable_precheck = "Enable precheck"
  tip_host = "Target server IP."
  tip_port = "Target service port. Default is 60001."
  tip_csv = "User account CSV used by the load run."
  tip_scenario_file = "Scenario JSON for phases, steps, ordering and variable extraction."
  tip_duration = "Single run duration, e.g. 60s."
  tip_concurrency = "Concurrent virtual users."
  tip_timeout = "Per-request timeout, e.g. 10s."
  tip_mode = "Connection strategy: reuse connection or open new connection."
  tip_scenario = "Built-in scenario type; can be combined with scenario JSON."
  tip_scenario_ref = "Preferred scenarioRef from scenario JSON for current run."
  tip_ap_rps = "Global throttle for rateLimited steps. 0 means unlimited."
  tip_pre_target = "Max valid users collected during precheck before the real test."
  tip_pre_conc = "Worker concurrency used in precheck."
  tip_skip_tls = "Skip TLS certificate verification (useful in test env/self-signed cert)."
  tip_enable_precheck = "Run authInfo precheck first to filter valid users."
  tip_remote_mode = "Run load test on Linux remote agent instead of local host."
  tip_remote_url = "Remote agent URL, e.g. http://192.168.1.10:18080."
  tip_pull_interval = "Polling interval for live metrics from remote agent."
  run = "Run"
  stop_local = "Stop Local"
  open = "Open Result"
  import = "Import Result"
  remote_list = "Remote Jobs"
  remote_stop = "Stop Job"
  scenario_design = "Scenario Designer"
  scenario_hint = "A scenario is an ordered list of APIs. Use Scenario Designer to define order and variable dependencies."
  design_save = "Save Design"
  design_add_phase = "Add Phase"
  design_del_phase = "Del Phase"
  design_add_step = "Add API"
  design_del_step = "Del API"
  design_up_step = "API Up"
  design_down_step = "API Down"
  local_stopped = "Local run stopped."
  remote_mode = "Remote Mode"
  remote_url = "Remote URL"
  pull_interval = "Pull Interval"
  pull_5s = "5s"
  pull_10s = "10s"
  last_none = "Last output: (none)"
  no_result = "No result yet."
  folder_not_found = "Result folder does not exist: {0}"
  starting = "Starting..."
  go_not_found = "Go not found: {0}"
  main_not_found = "Main not found: {0}"
  last_output = "Last output: {0}"
  done_log = "Done. Result: {0}"
  done_msg = "Load test finished."
  done_title = "Done"
  fail_log = "Failed. ExitCode={0}"
  fail_msg = "Run failed. Check log."
  fail_title = "Failed"
  err_title = "Error"
  info_title = "Info"
  popup_run_fail = "Run failed. Please check logs below."
  cmd_line = "Command: {0}"
  imported_log = "Imported result: {0}"
  scenario_saved = "Scenario saved: {0}"
  remote_job_started = "Remote job started: {0}"
  remote_start_fail = "Remote start failed: {0}"
  remote_status_fail = "Remote status fetch failed: {0}"
  remote_no_open = "Remote mode: open the output folder on Linux load host."
  remote_no_job = "No active remote job."
  remote_stopped = "Remote job stopped: {0}"
  remote_list_fail = "Fetch remote job list failed: {0}"
  remote_attached = "Attached remote job: {0}"
  scenario_editor_title = "Scenario Editor"
  scenarios_label = "Scenarios"
  interfaces_label = "Interfaces"
  phases_label = "Phases"
  steps_label = "Interfaces"
  preview_refresh = "Refresh Preview"
  preview_phases = "Phases Preview"
  preview_steps = "Interfaces Preview"
  add = "Add"
  delete = "Delete"
  up = "Up"
  down = "Down"
  save = "Save"
  cancel = "Cancel"
  load = "Load"
  step_col_name = "Interface Name"
  step_col_builtin = "builtin"
  step_col_method = "method"
  step_col_path = "path"
  step_col_rate = "rateLimited"
  step_col_success_codes = "successCodes(,)"
  step_col_extract = "extract(json)"
  step_col_headers = "headers(json)"
  step_col_body = "body(json)"
  step_col_continue = "continueOnFailure"
  step_col_skip = "skipBusinessCodeCheck"
  phase_col_name = "Phase Name"
  phase_col_duration = "Duration"
  phase_col_concurrency = "Concurrency"
  phase_col_rps = "accessPolicyRps"
  phase_col_scenario_ref = "scenarioRef"
  scenario_col_name = "Scenario Name"
  scenario_col_order = "Interface Order (,)"
  editor_parse_error = "Parse failed: {0}"
  dep_check_title = "Dependency Check"
  dep_check_warn = "Variable dependency risks found:"
  dep_check_continue = "Continue save anyway?"
  dep_check_ok = "No variable dependency issue found."
  dep_check_btn = "Check Dependency"
  scenario_ref_auto = "(auto)"
  metrics_title = "Performance Metrics"
  metrics_empty = "No metrics yet."
  metrics_fail = "Failed to read metrics: {0}"
  row_overall = "Overall"
  col_label = "Label"
  col_samples = "Samples"
  col_success = "Success"
  col_fail = "Fail"
  col_avg = "Avg(ms)"
  col_min = "Min(ms)"
  col_max = "Max(ms)"
  col_std = "StdDev"
  col_error = "Error %"
  col_tps = "TPS(RPS)"
  col_p95 = "P95(ms)"
  col_p99 = "P99(ms)"
  mode_reuse = "reuse_connection"
  mode_new = "new_connection"
  scenario_full = "full"
  scenario_auth = "auth_chain"
}

$script:lang = "zh"
function L {
  if ($script:lang -eq "zh") { return $Zh }
  return $En
}

function Get-ModeValue($display) {
  if ($display -eq $Zh.mode_reuse) { return "reuse_connection" }
  if ($display -eq $Zh.mode_new) { return "new_connection" }
  return "$display"
}

function Get-ScenarioValue($display) {
  if ($display -eq $Zh.scenario_full) { return "full" }
  if ($display -eq $Zh.scenario_auth) { return "auth_chain" }
  return "$display"
}

function BindModeCombo($cb, $value) {
  $t = L
  $cb.Items.Clear()
  [void]$cb.Items.Add($t.mode_reuse)
  [void]$cb.Items.Add($t.mode_new)
  if ($value -eq "new_connection") { $cb.SelectedIndex = 1 } else { $cb.SelectedIndex = 0 }
}

function BindScenarioCombo($cb, $value) {
  $t = L
  $cb.Items.Clear()
  [void]$cb.Items.Add($t.scenario_full)
  [void]$cb.Items.Add($t.scenario_auth)
  if ($value -eq "auth_chain") { $cb.SelectedIndex = 1 } else { $cb.SelectedIndex = 0 }
}

$form = New-Object System.Windows.Forms.Form
$form.StartPosition = "CenterScreen"
$form.Size = New-Object System.Drawing.Size(1240, 860)
$form.Font = New-Object System.Drawing.Font("Microsoft YaHei", 9)

$tabMain = New-Object System.Windows.Forms.TabControl
$tabMain.Location = New-Object System.Drawing.Point(8, 8)
$tabMain.Size = New-Object System.Drawing.Size(1210, 812)
$tabMain.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Bottom -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$form.Controls.Add($tabMain)

$tabExec = New-Object System.Windows.Forms.TabPage
$tabDesign = New-Object System.Windows.Forms.TabPage
[void]$tabMain.TabPages.Add($tabExec)
[void]$tabMain.TabPages.Add($tabDesign)

$uiTip = New-Object System.Windows.Forms.ToolTip
$uiTip.AutoPopDelay = 20000
$uiTip.InitialDelay = 300
$uiTip.ReshowDelay = 120
$uiTip.ShowAlways = $true

$y = 16
$gap = 34

$lblLang = New-Label "" 900 $y 70
$form.Controls.Add($lblLang)
$cbLang = New-Combo @($Zh.lang, $En.lang) $Zh.lang 970 $y 200
$form.Controls.Add($cbLang)

$cbRemoteMode = New-Object System.Windows.Forms.CheckBox
$cbRemoteMode.Location = New-Object System.Drawing.Point(20, $y)
$cbRemoteMode.Size = New-Object System.Drawing.Size(95, 24)
$cbRemoteMode.Checked = $false
$form.Controls.Add($cbRemoteMode)

$lblRemoteUrl = New-Label "" 120 $y 85
$form.Controls.Add($lblRemoteUrl)
$tbRemoteUrl = New-TextBox "http://127.0.0.1:18080" 205 $y 260
$form.Controls.Add($tbRemoteUrl)

$lblPull = New-Label "" 470 $y 80
$form.Controls.Add($lblPull)
$cbPull = New-Combo @("5s","10s") "5s" 550 $y 55
$form.Controls.Add($cbPull)

$btnRemoteList = New-Object System.Windows.Forms.Button
$form.Controls.Add($btnRemoteList)
$btnRemoteStop = New-Object System.Windows.Forms.Button
$form.Controls.Add($btnRemoteStop)

$y += $gap
$lblHost = New-Label "" 20 $y
$form.Controls.Add($lblHost)
$tbHost = New-TextBox "192.168.91.249" 170 $y 220
$form.Controls.Add($tbHost)

$lblPort = New-Label "" 430 $y 70
$form.Controls.Add($lblPort)
$tbPort = New-TextBox "60001" 510 $y 120
$tbPort.ReadOnly = $false
$tbPort.Enabled = $true
$tbPort.TabStop = $true
$form.Controls.Add($tbPort)
$tbPort.BringToFront()

$y += $gap
$lblCsv = New-Label "" 20 $y
$form.Controls.Add($lblCsv)
$tbCsv = New-TextBox ".\users-platform-password.csv" 170 $y 860
$form.Controls.Add($tbCsv)
$btnCsv = New-Object System.Windows.Forms.Button
$btnCsv.Location = New-Object System.Drawing.Point -ArgumentList 1040, ($y - 1)
$btnCsv.Size = New-Object System.Drawing.Size(90, 26)
$btnCsv.Add_Click({
  $picked = Open-FileDialog
  if ($picked) { $tbCsv.Text = $picked }
})
$form.Controls.Add($btnCsv)

$y += $gap
$lblScenarioFile = New-Label "" 20 $y
$form.Controls.Add($lblScenarioFile)
$tbScenario = New-TextBox "" 170 $y 860
$form.Controls.Add($tbScenario)
$btnScenario = New-Object System.Windows.Forms.Button
$btnScenario.Location = New-Object System.Drawing.Point -ArgumentList 980, ($y - 1)
$btnScenario.Size = New-Object System.Drawing.Size(90, 26)
$btnScenario.Add_Click({
  $picked = Open-FileDialog
  if ($picked) { $tbScenario.Text = $picked; Refresh-DesignPreview; Refresh-ScenarioRefCombo }
})
$form.Controls.Add($btnScenario)

$btnScenarioDesign = New-Object System.Windows.Forms.Button
$btnScenarioDesign.Location = New-Object System.Drawing.Point -ArgumentList 1080, ($y - 1)
$btnScenarioDesign.Size = New-Object System.Drawing.Size(120, 26)
$form.Controls.Add($btnScenarioDesign)
$btnScenarioDesign.Visible = $true
$tbScenario.Add_Leave({ Refresh-ScenarioRefCombo })

$y += 24
$lblScenarioHint = New-Label "" 170 $y 1030 22
$form.Controls.Add($lblScenarioHint)

$y += $gap
$lblPub = New-Label "" 20 $y
$form.Controls.Add($lblPub)
$tbPub = New-TextBox "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=" 170 $y 670
$form.Controls.Add($tbPub)

$y += $gap
$lblDuration = New-Label "" 20 $y
$form.Controls.Add($lblDuration)
$tbDuration = New-TextBox "60s" 170 $y 120
$form.Controls.Add($tbDuration)

$lblConcurrency = New-Label "" 320 $y 110
$form.Controls.Add($lblConcurrency)
$tbConcurrency = New-TextBox "20" 430 $y 90
$form.Controls.Add($tbConcurrency)

$lblTimeout = New-Label "" 550 $y 80
$form.Controls.Add($lblTimeout)
$tbTimeout = New-TextBox "10s" 630 $y 90
$form.Controls.Add($tbTimeout)

$y += $gap
$lblMode = New-Label "" 20 $y
$form.Controls.Add($lblMode)
$cbMode = New-Combo @() "" 170 $y 170
$form.Controls.Add($cbMode)
BindModeCombo $cbMode "reuse_connection"

$lblScenario = New-Label "" 360 $y 70
$form.Controls.Add($lblScenario)
$cbScenario = New-Combo @() "" 440 $y 160
$form.Controls.Add($cbScenario)
BindScenarioCombo $cbScenario "full"

$lblScenarioRef = New-Label "" 700 $y 75
$form.Controls.Add($lblScenarioRef)
$cbScenarioRef = New-Combo @() "" 775 $y 170
$form.Controls.Add($cbScenarioRef)
[void]$cbScenarioRef.Items.Add("")
$cbScenarioRef.SelectedIndex = 0

$lblRps = New-Label "" 960 $y 130
$form.Controls.Add($lblRps)
$tbRps = New-TextBox "0" 1090 $y 90
$form.Controls.Add($tbRps)

$y += $gap
$lblUsername = New-Label "" 20 $y
$form.Controls.Add($lblUsername)
$tbUsername = New-TextBox "" 170 $y 170
$form.Controls.Add($tbUsername)

$lblPreTarget = New-Label "" 360 $y 120
$form.Controls.Add($lblPreTarget)
$tbPreTarget = New-TextBox "500" 490 $y 80
$form.Controls.Add($tbPreTarget)

$lblPreConc = New-Label "" 590 $y 160
$form.Controls.Add($lblPreConc)
$tbPreConc = New-TextBox "20" 760 $y 80
$form.Controls.Add($tbPreConc)

$y += $gap
$cbInsecure = New-Object System.Windows.Forms.CheckBox
$cbInsecure.Checked = $true
$cbInsecure.Location = New-Object System.Drawing.Point(170, $y)
$cbInsecure.Size = New-Object System.Drawing.Size(260, 24)
$form.Controls.Add($cbInsecure)

$cbPrecheck = New-Object System.Windows.Forms.CheckBox
$cbPrecheck.Checked = $true
$cbPrecheck.Location = New-Object System.Drawing.Point(430, $y)
$cbPrecheck.Size = New-Object System.Drawing.Size(260, 24)
$form.Controls.Add($cbPrecheck)

$y += 34
$cbRemoteMode.Location = New-Object System.Drawing.Point(20, $y)
$lblRemoteUrl.Location = New-Object System.Drawing.Point(130, $y)
$tbRemoteUrl.Location = New-Object System.Drawing.Point(215, $y)
$tbRemoteUrl.Size = New-Object System.Drawing.Size(420, 24)
$lblPull.Location = New-Object System.Drawing.Point(645, $y)
$cbPull.Location = New-Object System.Drawing.Point(725, $y)
$cbPull.Size = New-Object System.Drawing.Size(60, 24)

$btnRemoteList.Location = New-Object System.Drawing.Point(865, ($y - 2))
$btnRemoteList.Size = New-Object System.Drawing.Size(130, 28)
$btnRemoteStop.Location = New-Object System.Drawing.Point(1005, ($y - 2))
$btnRemoteStop.Size = New-Object System.Drawing.Size(130, 28)

$y += 38
$btnRun = New-Object System.Windows.Forms.Button
$btnRun.Location = New-Object System.Drawing.Point(170, $y)
$btnRun.Size = New-Object System.Drawing.Size(120, 32)
$form.Controls.Add($btnRun)

$btnStopLocal = New-Object System.Windows.Forms.Button
$btnStopLocal.Location = New-Object System.Drawing.Point(295, $y)
$btnStopLocal.Size = New-Object System.Drawing.Size(120, 32)
$btnStopLocal.Enabled = $false
$form.Controls.Add($btnStopLocal)

$btnOpen = New-Object System.Windows.Forms.Button
$btnOpen.Location = New-Object System.Drawing.Point(420, $y)
$btnOpen.Size = New-Object System.Drawing.Size(130, 32)
$form.Controls.Add($btnOpen)

$btnImport = New-Object System.Windows.Forms.Button
$btnImport.Location = New-Object System.Drawing.Point(560, $y)
$btnImport.Size = New-Object System.Drawing.Size(130, 32)
$form.Controls.Add($btnImport)

$lblOut = New-Object System.Windows.Forms.Label
$lblOut.Location = New-Object System.Drawing.Point -ArgumentList 20, ($y + 38)
$lblOut.Size = New-Object System.Drawing.Size(1190, 24)
$lblOut.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$form.Controls.Add($lblOut)

$y += 64
$lblMetrics = New-Label "" 20 $y 120
$form.Controls.Add($lblMetrics)

$gridMetrics = New-Object System.Windows.Forms.DataGridView
$gridMetrics.Location = New-Object System.Drawing.Point(20, ($y + 24))
$gridMetrics.Size = New-Object System.Drawing.Size(1190, 130)
$gridMetrics.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$gridMetrics.ReadOnly = $true
$gridMetrics.AllowUserToAddRows = $false
$gridMetrics.AllowUserToDeleteRows = $false
$gridMetrics.AllowUserToResizeRows = $false
$gridMetrics.RowHeadersVisible = $false
$gridMetrics.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
$gridMetrics.MultiSelect = $false
$gridMetrics.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::None
$gridMetrics.Columns.Add("label", "") | Out-Null
$gridMetrics.Columns.Add("samples", "") | Out-Null
$gridMetrics.Columns.Add("success", "") | Out-Null
$gridMetrics.Columns.Add("fail", "") | Out-Null
$gridMetrics.Columns.Add("avg", "") | Out-Null
$gridMetrics.Columns.Add("min", "") | Out-Null
$gridMetrics.Columns.Add("max", "") | Out-Null
$gridMetrics.Columns.Add("stddev", "") | Out-Null
$gridMetrics.Columns.Add("error", "") | Out-Null
$gridMetrics.Columns.Add("tps", "") | Out-Null
$gridMetrics.Columns.Add("p95", "") | Out-Null
$gridMetrics.Columns.Add("p99", "") | Out-Null
$gridMetrics.Columns["label"].Width = 130
$gridMetrics.Columns["samples"].Width = 68
$gridMetrics.Columns["success"].Width = 68
$gridMetrics.Columns["fail"].Width = 58
$gridMetrics.Columns["avg"].Width = 68
$gridMetrics.Columns["min"].Width = 68
$gridMetrics.Columns["max"].Width = 68
$gridMetrics.Columns["stddev"].Width = 78
$gridMetrics.Columns["error"].Width = 72
$gridMetrics.Columns["tps"].Width = 76
$gridMetrics.Columns["p95"].Width = 68
$gridMetrics.Columns["p99"].Width = 68
$form.Controls.Add($gridMetrics)

$y += 164
$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ScrollBars = "Vertical"
$logBox.ReadOnly = $true
$logBox.Location = New-Object System.Drawing.Point(20, $y)
$logBox.Size = New-Object System.Drawing.Size(1190, 170)
$logBox.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Bottom -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$form.Controls.Add($logBox)

$execControls = @(
  $lblLang,$cbLang,$cbRemoteMode,$lblRemoteUrl,$tbRemoteUrl,$lblPull,$cbPull,
  $btnRemoteList,$btnRemoteStop,
  $lblHost,$tbHost,$lblPort,$tbPort,
  $lblCsv,$tbCsv,$btnCsv,
  $lblPub,$tbPub,
  $lblDuration,$tbDuration,$lblConcurrency,$tbConcurrency,$lblTimeout,$tbTimeout,
  $lblMode,$cbMode,$lblScenario,$cbScenario,$lblScenarioRef,$cbScenarioRef,$lblRps,$tbRps,
  $lblUsername,$tbUsername,$lblPreTarget,$tbPreTarget,$lblPreConc,$tbPreConc,
  $cbInsecure,$cbPrecheck,
  $btnRun,$btnStopLocal,$btnOpen,$btnImport,
  $lblOut,$lblMetrics,$gridMetrics,$logBox
)
foreach ($c in $execControls) { if ($c) { $c.Parent = $tabExec } }

$designControls = @($lblScenarioFile,$tbScenario,$btnScenario,$btnScenarioDesign,$lblScenarioHint)
foreach ($c in $designControls) { if ($c) { $c.Parent = $tabDesign } }

$gbRemoteExec = New-Object System.Windows.Forms.GroupBox
$gbRemoteExec.Parent = $tabExec
$gbRemoteExec.Location = New-Object System.Drawing.Point(12, ($cbRemoteMode.Location.Y - 8))
$gbRemoteExec.Size = New-Object System.Drawing.Size(1198, 50)
$gbRemoteExec.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$tabExec.Controls.Add($gbRemoteExec)

$cbRemoteMode.Parent = $gbRemoteExec
$cbRemoteMode.Location = New-Object System.Drawing.Point(8, 20)
$lblRemoteUrl.Parent = $gbRemoteExec
$lblRemoteUrl.Location = New-Object System.Drawing.Point(115, 22)
$tbRemoteUrl.Parent = $gbRemoteExec
$tbRemoteUrl.Location = New-Object System.Drawing.Point(200, 19)
$tbRemoteUrl.Size = New-Object System.Drawing.Size(450, 24)
$lblPull.Parent = $gbRemoteExec
$lblPull.Location = New-Object System.Drawing.Point(660, 22)
$cbPull.Parent = $gbRemoteExec
$cbPull.Location = New-Object System.Drawing.Point(740, 19)
$cbPull.Size = New-Object System.Drawing.Size(60, 24)
$btnRemoteList.Parent = $gbRemoteExec
$btnRemoteList.Location = New-Object System.Drawing.Point(880, 16)
$btnRemoteList.Size = New-Object System.Drawing.Size(145, 28)
$btnRemoteStop.Parent = $gbRemoteExec
$btnRemoteStop.Location = New-Object System.Drawing.Point(1035, 16)
$btnRemoteStop.Size = New-Object System.Drawing.Size(145, 28)

$lblScenarioFile.Location = New-Object System.Drawing.Point(20, 26)
$tbScenario.Location = New-Object System.Drawing.Point(170, 26)
$tbScenario.Size = New-Object System.Drawing.Size(800, 24)
$btnScenario.Location = New-Object System.Drawing.Point(980, 24)
$btnScenarioDesign.Location = New-Object System.Drawing.Point(1080, 24)
$btnScenarioDesign.Size = New-Object System.Drawing.Size(120, 26)
$lblScenarioHint.Location = New-Object System.Drawing.Point(170, 56)
$lblScenarioHint.Size = New-Object System.Drawing.Size(1000, 44)

$btnDesignRefresh = New-Object System.Windows.Forms.Button
$btnDesignRefresh.Parent = $tabDesign
$btnDesignRefresh.Location = New-Object System.Drawing.Point(1000, 72)
$btnDesignRefresh.Size = New-Object System.Drawing.Size(200, 28)

$lblPhasesPreview = New-Object System.Windows.Forms.Label
$lblPhasesPreview.Parent = $tabDesign
$lblPhasesPreview.Location = New-Object System.Drawing.Point(20, 112)
$lblPhasesPreview.Size = New-Object System.Drawing.Size(120, 22)

$dgPhasesPreview = New-Object System.Windows.Forms.DataGridView
$dgPhasesPreview.Parent = $tabDesign
$dgPhasesPreview.Location = New-Object System.Drawing.Point(20, 136)
$dgPhasesPreview.Size = New-Object System.Drawing.Size(1180, 140)
$dgPhasesPreview.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$dgPhasesPreview.ReadOnly = $false
$dgPhasesPreview.AllowUserToAddRows = $true
$dgPhasesPreview.AllowUserToDeleteRows = $true
$dgPhasesPreview.RowHeadersVisible = $false
$dgPhasesPreview.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::Fill
$dgPhasesPreview.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
$dgPhasesPreview.MultiSelect = $true
$dgPhasesPreview.Columns.Add("name", "name") | Out-Null
$dgPhasesPreview.Columns.Add("duration", "duration") | Out-Null
$dgPhasesPreview.Columns.Add("concurrency", "concurrency") | Out-Null
$dgPhasesPreview.Columns.Add("rps", "accessPolicyRps") | Out-Null
$dgPhasesPreview.Columns.Add("scenarioRef", "scenarioRef") | Out-Null

$lblStepsPreview = New-Object System.Windows.Forms.Label
$lblStepsPreview.Parent = $tabDesign
$lblStepsPreview.Location = New-Object System.Drawing.Point(20, 322)
$lblStepsPreview.Size = New-Object System.Drawing.Size(120, 22)

$dgStepsPreview = New-Object System.Windows.Forms.DataGridView
$dgStepsPreview.Parent = $tabDesign
$dgStepsPreview.Location = New-Object System.Drawing.Point(20, 346)
$dgStepsPreview.Size = New-Object System.Drawing.Size(1180, 314)
$dgStepsPreview.Anchor = [System.Windows.Forms.AnchorStyles]::Top -bor [System.Windows.Forms.AnchorStyles]::Bottom -bor [System.Windows.Forms.AnchorStyles]::Left -bor [System.Windows.Forms.AnchorStyles]::Right
$dgStepsPreview.ReadOnly = $false
$dgStepsPreview.AllowUserToAddRows = $true
$dgStepsPreview.AllowUserToDeleteRows = $true
$dgStepsPreview.RowHeadersVisible = $false
$dgStepsPreview.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::None
$dgStepsPreview.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
$dgStepsPreview.MultiSelect = $true
$dgStepsPreview.Columns.Add("name", "name") | Out-Null
$dgStepsPreview.Columns.Add("builtin", "builtin") | Out-Null
$dgStepsPreview.Columns.Add("method", "method") | Out-Null
$dgStepsPreview.Columns.Add("path", "path") | Out-Null
$dgStepsPreview.Columns.Add("rate", "rateLimited") | Out-Null
$dgStepsPreview.Columns.Add("codes", "successCodes(,)") | Out-Null
$dgStepsPreview.Columns.Add("extract", "extract(json)") | Out-Null
$dgStepsPreview.Columns.Add("headers", "headers(json)") | Out-Null
$dgStepsPreview.Columns.Add("body", "body(json)") | Out-Null
$dgStepsPreview.Columns.Add("cont", "continueOnFailure") | Out-Null
$dgStepsPreview.Columns.Add("skip", "skipBusinessCodeCheck") | Out-Null
$dgStepsPreview.Columns["name"].Width = 120
$dgStepsPreview.Columns["builtin"].Width = 90
$dgStepsPreview.Columns["method"].Width = 70
$dgStepsPreview.Columns["path"].Width = 180
$dgStepsPreview.Columns["rate"].Width = 90
$dgStepsPreview.Columns["codes"].Width = 110
$dgStepsPreview.Columns["extract"].Width = 120
$dgStepsPreview.Columns["headers"].Width = 120
$dgStepsPreview.Columns["body"].Width = 120
$dgStepsPreview.Columns["cont"].Width = 120
$dgStepsPreview.Columns["skip"].Width = 150

$btnDesignAddPhase = New-Object System.Windows.Forms.Button
$btnDesignAddPhase.Parent = $tabDesign
$btnDesignAddPhase.Location = New-Object System.Drawing.Point(20, 286)
$btnDesignAddPhase.Size = New-Object System.Drawing.Size(96, 28)

$btnDesignDelPhase = New-Object System.Windows.Forms.Button
$btnDesignDelPhase.Parent = $tabDesign
$btnDesignDelPhase.Location = New-Object System.Drawing.Point(124, 286)
$btnDesignDelPhase.Size = New-Object System.Drawing.Size(96, 28)

$btnDesignAddStep = New-Object System.Windows.Forms.Button
$btnDesignAddStep.Parent = $tabDesign
$btnDesignAddStep.Location = New-Object System.Drawing.Point(140, 320)
$btnDesignAddStep.Size = New-Object System.Drawing.Size(96, 22)

$btnDesignDelStep = New-Object System.Windows.Forms.Button
$btnDesignDelStep.Parent = $tabDesign
$btnDesignDelStep.Location = New-Object System.Drawing.Point(244, 320)
$btnDesignDelStep.Size = New-Object System.Drawing.Size(96, 22)

$btnDesignUpStep = New-Object System.Windows.Forms.Button
$btnDesignUpStep.Parent = $tabDesign
$btnDesignUpStep.Location = New-Object System.Drawing.Point(348, 320)
$btnDesignUpStep.Size = New-Object System.Drawing.Size(96, 22)

$btnDesignDownStep = New-Object System.Windows.Forms.Button
$btnDesignDownStep.Parent = $tabDesign
$btnDesignDownStep.Location = New-Object System.Drawing.Point(452, 320)
$btnDesignDownStep.Size = New-Object System.Drawing.Size(96, 22)

$btnDesignSave = New-Object System.Windows.Forms.Button
$btnDesignSave.Parent = $tabDesign
$btnDesignSave.Location = New-Object System.Drawing.Point(1000, 286)
$btnDesignSave.Size = New-Object System.Drawing.Size(200, 28)

$script:lastOutputDir = ""
$script:remoteJobId = ""
$script:remoteLastLogs = ""
$script:remoteTimer = New-Object System.Windows.Forms.Timer
$script:remoteTimer.Interval = 5000
$script:localProc = $null
$script:localRunning = $false
$script:localRunDone = $false
$script:localExitCode = -1
$script:localOutputDir = ""
$script:localOutEventId = ""
$script:localErrEventId = ""
$script:localExitEventId = ""
$script:localLogQueue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$script:localUiTimer = New-Object System.Windows.Forms.Timer
$script:localUiTimer.Interval = 100
$script:localStopRequested = $false
$script:localStopAt = $null

function Apply-Tooltips {
  $t = L
  $uiTip.SetToolTip($lblHost, $t.tip_host); $uiTip.SetToolTip($tbHost, $t.tip_host)
  $uiTip.SetToolTip($lblPort, $t.tip_port); $uiTip.SetToolTip($tbPort, $t.tip_port)
  $uiTip.SetToolTip($lblCsv, $t.tip_csv); $uiTip.SetToolTip($tbCsv, $t.tip_csv)
  $uiTip.SetToolTip($lblScenarioFile, $t.tip_scenario_file); $uiTip.SetToolTip($tbScenario, $t.tip_scenario_file)
  $uiTip.SetToolTip($lblDuration, $t.tip_duration); $uiTip.SetToolTip($tbDuration, $t.tip_duration)
  $uiTip.SetToolTip($lblConcurrency, $t.tip_concurrency); $uiTip.SetToolTip($tbConcurrency, $t.tip_concurrency)
  $uiTip.SetToolTip($lblTimeout, $t.tip_timeout); $uiTip.SetToolTip($tbTimeout, $t.tip_timeout)
  $uiTip.SetToolTip($lblMode, $t.tip_mode); $uiTip.SetToolTip($cbMode, $t.tip_mode)
  $uiTip.SetToolTip($lblScenario, $t.tip_scenario); $uiTip.SetToolTip($cbScenario, $t.tip_scenario)
  $uiTip.SetToolTip($lblScenarioRef, $t.tip_scenario_ref); $uiTip.SetToolTip($cbScenarioRef, $t.tip_scenario_ref)
  $uiTip.SetToolTip($lblRps, $t.tip_ap_rps); $uiTip.SetToolTip($tbRps, $t.tip_ap_rps)
  $uiTip.SetToolTip($lblPreTarget, $t.tip_pre_target); $uiTip.SetToolTip($tbPreTarget, $t.tip_pre_target)
  $uiTip.SetToolTip($lblPreConc, $t.tip_pre_conc); $uiTip.SetToolTip($tbPreConc, $t.tip_pre_conc)
  $uiTip.SetToolTip($cbInsecure, $t.tip_skip_tls)
  $uiTip.SetToolTip($cbPrecheck, $t.tip_enable_precheck)
  $uiTip.SetToolTip($cbRemoteMode, $t.tip_remote_mode)
  $uiTip.SetToolTip($lblRemoteUrl, $t.tip_remote_url); $uiTip.SetToolTip($tbRemoteUrl, $t.tip_remote_url)
  $uiTip.SetToolTip($lblPull, $t.tip_pull_interval); $uiTip.SetToolTip($cbPull, $t.tip_pull_interval)
  $uiTip.SetToolTip($btnScenarioDesign, $t.scenario_design)
  $uiTip.SetToolTip($btnDesignRefresh, $t.preview_refresh)
}

function Get-PullIntervalSec {
  $v = [string]$cbPull.SelectedItem
  if ($v -eq "10s") { return 10 }
  return 5
}

function Show-MetricsFromSummaryObj([object]$obj) {
  if ($null -eq $obj) { return }
  $t = L
  try {
    $gridMetrics.Rows.Clear()
    $total = [double]$obj.total_steps
    $failed = [double]$obj.failed_steps
    $overallErr = 0
    if ($total -gt 0) { $overallErr = ($failed / $total) * 100 }
    [void]$gridMetrics.Rows.Add(
      $t.row_overall,
      [int]$obj.total_steps,
      [int]$obj.successful_steps,
      [int]$obj.failed_steps,
      "-",
      "-",
      "-",
      "-",
      ("{0:N2}%" -f $overallErr),
      ("{0:N2}" -f [double]$obj.overall_rps),
      ("{0:N0}" -f [double]$obj.overall_p95_ms),
      ("{0:N0}" -f [double]$obj.overall_p99_ms)
    )
    if ($obj.steps) {
      foreach ($p in $obj.steps.PSObject.Properties) {
        $step = $p.Name
        $v = $p.Value
        $stepCount = [double]$v.count
        $stepFail = [double]$v.fail
        $stepErr = 0
        if ($stepCount -gt 0) { $stepErr = ($stepFail / $stepCount) * 100 }
        [void]$gridMetrics.Rows.Add(
          $step,
          [int]$v.count,
          [int]$v.success,
          [int]$v.fail,
          "-",
          "-",
          "-",
          "-",
          ("{0:N2}%" -f $stepErr),
          ("{0:N2}" -f [double]$v.rps),
          ("{0:N0}" -f [double]$v.p95_ms),
          ("{0:N0}" -f [double]$v.p99_ms)
        )
      }
    }
  } catch {
  }
}

function Refresh-DesignPreview {
  $dgPhasesPreview.Rows.Clear()
  $dgStepsPreview.Rows.Clear()
  $path = S $tbScenario.Text
  if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path $path)) { return }
  try {
    $cfg = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.phases) {
      foreach ($p in $cfg.phases) {
        [void]$dgPhasesPreview.Rows.Add($p.name, $p.duration, $p.concurrency, $p.accessPolicyRps, $p.scenarioRef)
      }
    }
    $previewItems = @()
    if ($cfg.interfaces) { $previewItems = @($cfg.interfaces) }
    elseif ($cfg.steps) { $previewItems = @($cfg.steps) }
    if ($previewItems.Count -gt 0) {
      foreach ($s in $previewItems) {
        $codes = ""
        if ($s.successCodes) { $codes = ($s.successCodes -join ",") }
        [void]$dgStepsPreview.Rows.Add(
          $s.name, $s.builtin, $s.method, $s.path, $s.rateLimited,
          $codes, (Json-Compress $s.extract), (Json-Compress $s.headers),
          (Json-Compress $s.body), $s.continueOnFailure, $s.skipBusinessCodeCheck
        )
      }
    }
  } catch {
  }
  Refresh-ScenarioRefCombo
}

function Save-DesignToScenarioFile {
  $t = L
  try {
    $path = S $tbScenario.Text
    if ([string]::IsNullOrWhiteSpace($path)) {
      $picked = Open-SaveScenarioDialog
      if ([string]::IsNullOrWhiteSpace($picked)) { return }
      $path = $picked
      $tbScenario.Text = $path
    }

    $cfg = $null
    if (Test-Path $path) {
      $cfg = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    } else {
      $cfg = [pscustomobject]@{}
    }

    $phases = @()
    foreach ($r in $dgPhasesPreview.Rows) {
      if ($r.IsNewRow) { continue }
      $name = S $r.Cells["name"].Value
      if ($name -eq "") { continue }
      $ph = [ordered]@{
        name = $name
        duration = S $r.Cells["duration"].Value
        concurrency = (To-Int $r.Cells["concurrency"].Value 1)
        accessPolicyRps = (To-Int $r.Cells["rps"].Value 0)
      }
      $sref = S $r.Cells["scenarioRef"].Value
      if ($sref -ne "") { $ph.scenarioRef = $sref }
      $phases += $ph
    }
    Set-OrAddProperty $cfg "phases" $phases

    $interfaces = @()
    foreach ($r in $dgStepsPreview.Rows) {
      if ($r.IsNewRow) { continue }
      $name = S $r.Cells["name"].Value
      if ($name -eq "") { continue }
      $st = [ordered]@{ name = $name }
      $builtin = S $r.Cells["builtin"].Value
      $method = S $r.Cells["method"].Value
      $pathv = S $r.Cells["path"].Value
      if ($builtin -ne "") { $st.builtin = $builtin }
      if ($method -ne "") { $st.method = $method }
      if ($pathv -ne "") { $st.path = $pathv }
      $st.rateLimited = (To-Bool $r.Cells["rate"].Value $false)
      $codes = S $r.Cells["codes"].Value
      if ($codes -ne "") {
        $st.successCodes = @($codes.Split(",") | ForEach-Object { S $_ } | Where-Object { $_ -ne "" })
      }
      $extract = S $r.Cells["extract"].Value
      if ($extract -ne "") { $st.extract = ($extract | ConvertFrom-Json) }
      $headers = S $r.Cells["headers"].Value
      if ($headers -ne "") { $st.headers = ($headers | ConvertFrom-Json) }
      $body = S $r.Cells["body"].Value
      if ($body -ne "") { $st.body = ($body | ConvertFrom-Json) }
      $st.continueOnFailure = (To-Bool $r.Cells["cont"].Value $false)
      $st.skipBusinessCodeCheck = (To-Bool $r.Cells["skip"].Value $false)
      $interfaces += $st
    }
    Set-OrAddProperty $cfg "interfaces" $interfaces

    if ((-not (Has-Prop $cfg "scenarios")) -or (-not $cfg.scenarios) -or (@($cfg.scenarios).Count -eq 0)) {
      $defaultScenario = [ordered]@{
        name = "default"
        steps = @($interfaces | ForEach-Object { [ordered]@{ interface = $_.name } })
      }
      Set-OrAddProperty $cfg "scenarios" @($defaultScenario)
      Set-OrAddProperty $cfg "scenarioRef" "default"
    }

    $expanded = Get-ExpandedStepsFromModel $cfg ""
    if ($expanded.Count -gt 0) {
      Set-OrAddProperty $cfg "steps" $expanded
    }

    $json = $cfg | ConvertTo-Json -Depth 30
    Set-Content -LiteralPath $path -Value $json -Encoding UTF8
    $logBox.AppendText(([string]::Format($t.scenario_saved, $path)) + [Environment]::NewLine)
    Refresh-DesignPreview
    Refresh-ScenarioRefCombo
  } catch {
    [System.Windows.Forms.MessageBox]::Show([string]::Format($t.editor_parse_error, $_.Exception.Message), $t.err_title)
  }
}

function Start-RemotePolling {
  $script:remoteTimer.Interval = (Get-PullIntervalSec) * 1000
  $script:remoteTimer.Stop()
  $script:remoteTimer.Start()
}

function Stop-RemotePolling {
  $script:remoteTimer.Stop()
}

function Stop-LocalEventHandlers {
  foreach ($sid in @($script:localOutEventId, $script:localErrEventId, $script:localExitEventId)) {
    if (-not [string]::IsNullOrWhiteSpace($sid)) {
      Unregister-Event -SourceIdentifier $sid -ErrorAction SilentlyContinue
      Remove-Event -SourceIdentifier $sid -ErrorAction SilentlyContinue
    }
  }
  $script:localOutEventId = ""
  $script:localErrEventId = ""
  $script:localExitEventId = ""
}

function Poll-RemoteStatus {
  if ([string]::IsNullOrWhiteSpace($script:remoteJobId)) { return }
  $t = L
  $base = (S $tbRemoteUrl.Text).TrimEnd("/")
  $url = $base + "/api/run/" + $script:remoteJobId + "/status"
  $resp = Invoke-RestMethod -Method Get -Uri $url -TimeoutSec 10
  if ($resp.output_dir) {
    $script:lastOutputDir = [string]$resp.output_dir
    $lblOut.Text = [string]::Format($t.last_output, $script:lastOutputDir)
  }
  if ($resp.logs -ne $null) {
    $newLogs = [string]$resp.logs
    if ($newLogs -ne $script:remoteLastLogs) {
      $script:remoteLastLogs = $newLogs
      $logBox.Text = $newLogs
      $logBox.SelectionStart = $logBox.TextLength
      $logBox.ScrollToCaret()
    }
  }
  if ($resp.summary) { Show-MetricsFromSummaryObj $resp.summary }

  $status = ([string]$resp.status).ToLower()
  if ($status -eq "done" -or $status -eq "failed" -or $status -eq "stopped") {
    Stop-RemotePolling
    $btnRun.Enabled = $true
    if ($status -eq "failed") {
      $logBox.AppendText([Environment]::NewLine + [string]::Format($t.fail_log, $resp.exit_code) + [Environment]::NewLine)
    } elseif ($status -eq "stopped") {
      $logBox.AppendText([Environment]::NewLine + [string]::Format($t.remote_stopped, $script:remoteJobId) + [Environment]::NewLine)
    } else {
      $logBox.AppendText([Environment]::NewLine + [string]::Format($t.done_log, [string]$resp.output_dir) + [Environment]::NewLine)
    }
  }
}

function Reset-MetricsGrid {
  $t = L
  $gridMetrics.Rows.Clear()
  [void]$gridMetrics.Rows.Add($t.metrics_empty, "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-")
}

function Get-LatencyStats([double[]]$values) {
  if (-not $values -or $values.Count -eq 0) { return $null }
  $sum = ($values | Measure-Object -Sum).Sum
  $avg = $sum / $values.Count
  $min = ($values | Measure-Object -Minimum).Minimum
  $max = ($values | Measure-Object -Maximum).Maximum
  $var = 0.0
  foreach ($v in $values) {
    $d = $v - $avg
    $var += ($d * $d)
  }
  $std = [Math]::Sqrt($var / $values.Count)
  return @{
    avg = $avg
    min = $min
    max = $max
    std = $std
  }
}

function Load-TimelineStats([string]$timelineFile) {
  $map = @{}
  if (-not (Test-Path $timelineFile)) { return $map }
  $rows = Import-Csv -LiteralPath $timelineFile
  if (-not $rows -or $rows.Count -eq 0) { return $map }

  $all = @()
  foreach ($r in $rows) {
    $lat = 0.0
    if ([double]::TryParse([string]$r.latency_ms, [ref]$lat)) { $all += $lat }
  }
  $allStats = Get-LatencyStats $all
  if ($allStats) { $map["__overall__"] = $allStats }

  $groups = $rows | Group-Object -Property step
  foreach ($g in $groups) {
    $vals = @()
    foreach ($r in $g.Group) {
      $lat = 0.0
      if ([double]::TryParse([string]$r.latency_ms, [ref]$lat)) { $vals += $lat }
    }
    $st = Get-LatencyStats $vals
    if ($st) { $map[[string]$g.Name] = $st }
  }
  return $map
}

function To-Int([object]$v, [int]$default = 0) {
  $n = 0
  if ([int]::TryParse([string]$v, [ref]$n)) { return $n }
  return $default
}

function To-Bool([object]$v, [bool]$default = $false) {
  if ($v -is [bool]) { return [bool]$v }
  $s = ([string]$v).Trim().ToLower()
  if ($s -eq "true" -or $s -eq "1" -or $s -eq "yes") { return $true }
  if ($s -eq "false" -or $s -eq "0" -or $s -eq "no") { return $false }
  return $default
}

function Json-Compress([object]$v) {
  if ($null -eq $v) { return "" }
  return ($v | ConvertTo-Json -Depth 30 -Compress)
}

function Move-GridRow([System.Windows.Forms.DataGridView]$grid, [int]$from, [int]$to) {
  if ($from -lt 0 -or $to -lt 0 -or $from -ge $grid.Rows.Count -or $to -ge $grid.Rows.Count) { return }
  $vals = @()
  for ($i = 0; $i -lt $grid.Columns.Count; $i++) {
    $vals += $grid.Rows[$from].Cells[$i].Value
  }
  $grid.Rows.RemoveAt($from)
  [void]$grid.Rows.Insert($to, $vals)
  $grid.ClearSelection()
  $grid.Rows[$to].Selected = $true
}

function Set-OrAddProperty([object]$obj, [string]$name, [object]$value) {
  if ($null -eq $obj -or [string]::IsNullOrWhiteSpace($name)) { return }
  if ($obj.PSObject.Properties[$name]) {
    $obj.$name = $value
  } else {
    Add-Member -InputObject $obj -NotePropertyName $name -NotePropertyValue $value -Force
  }
}

function Has-Prop([object]$obj, [string]$name) {
  if ($null -eq $obj -or [string]::IsNullOrWhiteSpace($name)) { return $false }
  if ($null -eq $obj.PSObject) { return $false }
  return ($null -ne $obj.PSObject.Properties[$name])
}

function Get-ScenarioRefsFromFile([string]$path) {
  $out = @()
  if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path $path)) { return $out }
  try {
    $cfg = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if (Has-Prop $cfg "scenarios" -and $cfg.scenarios) {
      foreach ($sc in @($cfg.scenarios)) {
        $n = S $sc.name
        if ($n -ne "" -and -not $out.Contains($n)) { $out += $n }
      }
    }
    if (Has-Prop $cfg "scenarioRef") {
      $n = S $cfg.scenarioRef
      if ($n -ne "" -and -not $out.Contains($n)) { $out = @($n) + $out }
    }
    foreach ($p in @($cfg.phases)) {
      if (Has-Prop $p "scenarioRef") {
        $n = S $p.scenarioRef
        if ($n -ne "" -and -not $out.Contains($n)) { $out += $n }
      }
    }
  } catch {
  }
  return $out
}

function Refresh-ScenarioRefCombo {
  $t = L
  $path = S $tbScenario.Text
  $current = S $cbScenarioRef.Text
  $refs = Get-ScenarioRefsFromFile $path
  $cbScenarioRef.Items.Clear()
  [void]$cbScenarioRef.Items.Add($t.scenario_ref_auto)
  foreach ($r in $refs) { [void]$cbScenarioRef.Items.Add($r) }
  if ($current -ne "" -and $current -ne $t.scenario_ref_auto -and $cbScenarioRef.Items.Contains($current)) {
    $cbScenarioRef.SelectedItem = $current
  } else {
    $cbScenarioRef.SelectedIndex = 0
  }
}

function Get-ExpandedStepsFromModel([object]$cfg, [string]$preferredScenario = "") {
  if ($null -eq $cfg) { return @() }

  if ((-not (Has-Prop $cfg "interfaces")) -or (-not $cfg.interfaces) -or (-not (Has-Prop $cfg "scenarios")) -or (-not $cfg.scenarios)) {
    if (Has-Prop $cfg "steps" -and $cfg.steps) { return @($cfg.steps) }
    return @()
  }

  $ifaceMap = @{}
  foreach ($it in @($cfg.interfaces)) {
    $iname = S $it.name
    if ($iname -ne "") { $ifaceMap[$iname] = $it }
  }
  if ($ifaceMap.Count -eq 0) {
    if (Has-Prop $cfg "steps" -and $cfg.steps) { return @($cfg.steps) }
    return @()
  }

  $scenarioName = S $preferredScenario
  if ($scenarioName -eq "" -and (Has-Prop $cfg "scenarioRef")) {
    $scenarioName = S $cfg.scenarioRef
  }
  if ($scenarioName -eq "" -and (Has-Prop $cfg "phases") -and $cfg.phases) {
    foreach ($p in @($cfg.phases)) {
      $cand = ""
      if (Has-Prop $p "scenarioRef") { $cand = S $p.scenarioRef }
      if ($cand -ne "") { $scenarioName = $cand; break }
    }
  }

  $target = $null
  if ($scenarioName -ne "") {
    foreach ($sc in @($cfg.scenarios)) {
      if ((S $sc.name) -eq $scenarioName) { $target = $sc; break }
    }
  }
  if ($null -eq $target) {
    $all = @($cfg.scenarios)
    if ($all.Count -gt 0) { $target = $all[0] }
  }
  if ($null -eq $target) { return @() }

  $rawSteps = @()
  if (Has-Prop $target "steps" -and $target.steps) { $rawSteps = @($target.steps) }
  if ($rawSteps.Count -eq 1 -and $rawSteps[0] -is [string] -and $rawSteps[0].Contains(",")) {
    $rawSteps = @($rawSteps[0].Split(",") | ForEach-Object { S $_ } | Where-Object { $_ -ne "" })
  }

  $out = @()
  foreach ($item in $rawSteps) {
    $ifaceName = ""
    $stepName = ""
    if ($item -is [string]) {
      $ifaceName = S $item
    } else {
      if (Has-Prop $item "interface") { $ifaceName = S $item.interface }
      elseif (Has-Prop $item "interfaceName") { $ifaceName = S $item.interfaceName }
      elseif (Has-Prop $item "name") { $ifaceName = S $item.name }
      if (Has-Prop $item "stepName") { $stepName = S $item.stepName }
    }
    if ($ifaceName -eq "" -or -not $ifaceMap.ContainsKey($ifaceName)) { continue }

    $iface = $ifaceMap[$ifaceName]
    $st = [ordered]@{}
    $st.name = $(if ($stepName -ne "") { $stepName } else { S $iface.name })

    foreach ($k in @("builtin", "method", "path", "successCodes", "extract", "headers", "body", "rateLimited", "continueOnFailure", "skipBusinessCodeCheck")) {
      if (Has-Prop $iface $k) { $st[$k] = $iface.$k }
    }

    if (-not ($item -is [string])) {
      foreach ($k in @("builtin", "method", "path", "successCodes", "extract", "headers", "body", "rateLimited", "continueOnFailure", "skipBusinessCodeCheck")) {
        if (Has-Prop $item $k) { $st[$k] = $item.$k }
      }
      if (Has-Prop $item "name" -and -not [string]::IsNullOrWhiteSpace((S $item.name))) {
        $st.name = S $item.name
      }
    }

    $out += $st
  }

  if ($out.Count -eq 0 -and (Has-Prop $cfg "steps") -and $cfg.steps) {
    return @($cfg.steps)
  }
  return $out
}

function Extract-TemplateVars([string]$text) {
  $out = @()
  if ([string]::IsNullOrWhiteSpace($text)) { return $out }
  foreach ($m in [System.Text.RegularExpressions.Regex]::Matches($text, '\$\{([A-Za-z0-9_]+)\}')) {
    $n = S $m.Groups[1].Value
    if ($n -ne "" -and -not $out.Contains($n)) { $out += $n }
  }
  return $out
}

function Check-ScenarioDependencyWarnings([System.Windows.Forms.DataGridView]$dgInterfaces, [System.Windows.Forms.DataGridView]$dgScenarios) {
  $warnings = @()
  $ifaceRows = @{}
  foreach ($r in $dgInterfaces.Rows) {
    if ($r.IsNewRow) { continue }
    $name = S $r.Cells["name"].Value
    if ($name -eq "") { continue }
    $ifaceRows[$name] = $r
  }
  if ($ifaceRows.Count -eq 0) { return $warnings }

  $baseVars = @(
    "host","port","publicKey","username","ipPrivate","NginxIP","acePort","ipPublic",
    "agentVersion","devId","osVersion","osName","os","devType","devName","brand",
    "isRoot","mac","authType","isSecondAuth","code","cpuArchitecture","brandName",
    "brandModel","osTypeDetails","riskData","sessionId"
  )

  foreach ($sr in $dgScenarios.Rows) {
    if ($sr.IsNewRow) { continue }
    $sname = S $sr.Cells["name"].Value
    if ($sname -eq "") { continue }
    $orderText = S $sr.Cells["order"].Value
    if ($orderText -eq "") { continue }
    $seq = @($orderText.Split(",") | ForEach-Object { S $_ } | Where-Object { $_ -ne "" })
    $available = @{}
    foreach ($v in $baseVars) { $available[$v] = $true }

    foreach ($iname in $seq) {
      if (-not $ifaceRows.ContainsKey($iname)) {
        $warnings += "[$sname] interface not found: $iname"
        continue
      }
      $r = $ifaceRows[$iname]
      $raws = @(
        (S $r.Cells["path"].Value),
        (S $r.Cells["headers"].Value),
        (S $r.Cells["body"].Value)
      )
      $used = @()
      foreach ($txt in $raws) {
        foreach ($v in (Extract-TemplateVars $txt)) {
          if (-not $used.Contains($v)) { $used += $v }
        }
      }
      foreach ($v in $used) {
        if (-not $available.ContainsKey($v)) {
          $warnings += "[$sname/$iname] missing var: `${$v}"
        }
      }

      $extractText = S $r.Cells["extract"].Value
      if ($extractText -ne "") {
        try {
          $extractObj = $extractText | ConvertFrom-Json
          if ($extractObj) {
            foreach ($p in $extractObj.PSObject.Properties) {
              $k = S $p.Name
              if ($k -ne "") { $available[$k] = $true }
            }
          }
        } catch {
          $warnings += "[$sname/$iname] extract json invalid"
        }
      }
    }
  }
  return $warnings
}

function Build-ScenarioRuntimeFile([string]$scenarioPath) {
  if ([string]::IsNullOrWhiteSpace($scenarioPath) -or -not (Test-Path $scenarioPath)) {
    return $scenarioPath
  }
  $cfg = Get-Content -LiteralPath $scenarioPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $modeValue = Get-ModeValue($cbMode.SelectedItem)
  $scenarioValue = Get-ScenarioValue($cbScenario.SelectedItem)

  Set-OrAddProperty $cfg "host" (S $tbHost.Text)
  Set-OrAddProperty $cfg "port" (To-Int $tbPort.Text 60001)
  Set-OrAddProperty $cfg "publicKey" (S $tbPub.Text)
  Set-OrAddProperty $cfg "csv" (S $tbCsv.Text)
  Set-OrAddProperty $cfg "duration" (S $tbDuration.Text)
  Set-OrAddProperty $cfg "concurrency" (To-Int $tbConcurrency.Text 20)
  Set-OrAddProperty $cfg "timeout" (S $tbTimeout.Text)
  Set-OrAddProperty $cfg "mode" $modeValue
  Set-OrAddProperty $cfg "scenario" $scenarioValue
  Set-OrAddProperty $cfg "insecure" $cbInsecure.Checked
  Set-OrAddProperty $cfg "precheck" $cbPrecheck.Checked
  Set-OrAddProperty $cfg "precheckTarget" (To-Int $tbPreTarget.Text 500)
  Set-OrAddProperty $cfg "precheckConcurrency" (To-Int $tbPreConc.Text 20)
  Set-OrAddProperty $cfg "accessPolicyRps" (To-Int $tbRps.Text 0)
  if (-not [string]::IsNullOrWhiteSpace((S $tbUsername.Text))) {
    Set-OrAddProperty $cfg "username" (S $tbUsername.Text)
  }

  $scenarioRef = S $cbScenarioRef.Text
  if ($scenarioRef -ne "" -and $scenarioRef -ne (L).scenario_ref_auto) {
    Set-OrAddProperty $cfg "scenarioRef" $scenarioRef
  }

  $expandedSteps = Get-ExpandedStepsFromModel $cfg $scenarioRef
  if ($expandedSteps.Count -gt 0) {
    Set-OrAddProperty $cfg "steps" $expandedSteps
  }

  $runtimeDir = Join-Path $workdir "_runtime"
  if (-not (Test-Path $runtimeDir)) { [void](New-Item -ItemType Directory -Path $runtimeDir) }
  $runtimePath = Join-Path $runtimeDir ("scenario-runtime-" + (Get-Date -Format "yyyyMMdd-HHmmss-fff") + ".json")
  Set-Content -LiteralPath $runtimePath -Value ($cfg | ConvertTo-Json -Depth 30) -Encoding UTF8
  return $runtimePath
}

function Open-ScenarioEditor {
  $t = L
  $f = New-Object System.Windows.Forms.Form
  $f.Text = $t.scenario_editor_title
  $f.StartPosition = "CenterParent"
  $f.Size = New-Object System.Drawing.Size(1180, 760)
  $f.Font = $form.Font

  $lblPath = New-Object System.Windows.Forms.Label
  $lblPath.Text = "scenario.json"
  $lblPath.Location = New-Object System.Drawing.Point(20, 16)
  $lblPath.Size = New-Object System.Drawing.Size(100, 22)
  $f.Controls.Add($lblPath)

  $tbPath = New-Object System.Windows.Forms.TextBox
  $tbPath.Location = New-Object System.Drawing.Point(120, 14)
  $tbPath.Size = New-Object System.Drawing.Size(760, 24)
  $tbPath.Text = [string]$tbScenario.Text
  $f.Controls.Add($tbPath)

  $btnLoad = New-Object System.Windows.Forms.Button
  $btnLoad.Location = New-Object System.Drawing.Point(890, 12)
  $btnLoad.Size = New-Object System.Drawing.Size(80, 28)
  $btnLoad.Text = $t.load
  $f.Controls.Add($btnLoad)

  $btnPickSave = New-Object System.Windows.Forms.Button
  $btnPickSave.Location = New-Object System.Drawing.Point(980, 12)
  $btnPickSave.Size = New-Object System.Drawing.Size(160, 28)
  $btnPickSave.Text = "Save As..."
  $f.Controls.Add($btnPickSave)

  $lblScenarios = New-Object System.Windows.Forms.Label
  $lblScenarios.Text = $t.scenarios_label
  $lblScenarios.Location = New-Object System.Drawing.Point(20, 52)
  $lblScenarios.Size = New-Object System.Drawing.Size(120, 22)
  $f.Controls.Add($lblScenarios)

  $dgScenarios = New-Object System.Windows.Forms.DataGridView
  $dgScenarios.Location = New-Object System.Drawing.Point(20, 76)
  $dgScenarios.Size = New-Object System.Drawing.Size(540, 170)
  $dgScenarios.AllowUserToAddRows = $false
  $dgScenarios.AllowUserToDeleteRows = $false
  $dgScenarios.RowHeadersVisible = $false
  $dgScenarios.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
  $dgScenarios.MultiSelect = $false
  $dgScenarios.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::Fill
  $dgScenarios.Columns.Add("name", $t.scenario_col_name) | Out-Null
  $dgScenarios.Columns.Add("order", $t.scenario_col_order) | Out-Null
  $f.Controls.Add($dgScenarios)

  $btnScenarioAdd = New-Object System.Windows.Forms.Button
  $btnScenarioAdd.Location = New-Object System.Drawing.Point(20, 252)
  $btnScenarioAdd.Size = New-Object System.Drawing.Size(80, 28)
  $btnScenarioAdd.Text = $t.add
  $f.Controls.Add($btnScenarioAdd)

  $btnScenarioDel = New-Object System.Windows.Forms.Button
  $btnScenarioDel.Location = New-Object System.Drawing.Point(108, 252)
  $btnScenarioDel.Size = New-Object System.Drawing.Size(80, 28)
  $btnScenarioDel.Text = $t.delete
  $f.Controls.Add($btnScenarioDel)

  $lblPhases = New-Object System.Windows.Forms.Label
  $lblPhases.Text = $t.phases_label
  $lblPhases.Location = New-Object System.Drawing.Point(580, 52)
  $lblPhases.Size = New-Object System.Drawing.Size(120, 22)
  $f.Controls.Add($lblPhases)

  $dgPhases = New-Object System.Windows.Forms.DataGridView
  $dgPhases.Location = New-Object System.Drawing.Point(580, 76)
  $dgPhases.Size = New-Object System.Drawing.Size(560, 170)
  $dgPhases.AllowUserToAddRows = $false
  $dgPhases.AllowUserToDeleteRows = $false
  $dgPhases.RowHeadersVisible = $false
  $dgPhases.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
  $dgPhases.MultiSelect = $true
  $dgPhases.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::Fill
  $dgPhases.Columns.Add("name", $t.phase_col_name) | Out-Null
  $dgPhases.Columns.Add("duration", $t.phase_col_duration) | Out-Null
  $dgPhases.Columns.Add("concurrency", $t.phase_col_concurrency) | Out-Null
  $dgPhases.Columns.Add("rps", $t.phase_col_rps) | Out-Null
  $dgPhases.Columns.Add("scenarioRef", $t.phase_col_scenario_ref) | Out-Null
  $f.Controls.Add($dgPhases)

  $btnPhaseAdd = New-Object System.Windows.Forms.Button
  $btnPhaseAdd.Location = New-Object System.Drawing.Point(580, 252)
  $btnPhaseAdd.Size = New-Object System.Drawing.Size(80, 28)
  $btnPhaseAdd.Text = $t.add
  $f.Controls.Add($btnPhaseAdd)

  $btnPhaseDel = New-Object System.Windows.Forms.Button
  $btnPhaseDel.Location = New-Object System.Drawing.Point(668, 252)
  $btnPhaseDel.Size = New-Object System.Drawing.Size(80, 28)
  $btnPhaseDel.Text = $t.delete
  $f.Controls.Add($btnPhaseDel)

  $lblInterfaces = New-Object System.Windows.Forms.Label
  $lblInterfaces.Text = $t.interfaces_label
  $lblInterfaces.Location = New-Object System.Drawing.Point(20, 288)
  $lblInterfaces.Size = New-Object System.Drawing.Size(120, 22)
  $f.Controls.Add($lblInterfaces)

  $dgInterfaces = New-Object System.Windows.Forms.DataGridView
  $dgInterfaces.Location = New-Object System.Drawing.Point(20, 312)
  $dgInterfaces.Size = New-Object System.Drawing.Size(1120, 340)
  $dgInterfaces.AllowUserToAddRows = $false
  $dgInterfaces.AllowUserToDeleteRows = $false
  $dgInterfaces.RowHeadersVisible = $false
  $dgInterfaces.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
  $dgInterfaces.MultiSelect = $true
  $dgInterfaces.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::None
  $dgInterfaces.Columns.Add("name", $t.step_col_name) | Out-Null
  $dgInterfaces.Columns.Add("builtin", $t.step_col_builtin) | Out-Null
  $dgInterfaces.Columns.Add("method", $t.step_col_method) | Out-Null
  $dgInterfaces.Columns.Add("path", $t.step_col_path) | Out-Null
  $dgInterfaces.Columns.Add("rate", $t.step_col_rate) | Out-Null
  $dgInterfaces.Columns.Add("codes", $t.step_col_success_codes) | Out-Null
  $dgInterfaces.Columns.Add("extract", $t.step_col_extract) | Out-Null
  $dgInterfaces.Columns.Add("headers", $t.step_col_headers) | Out-Null
  $dgInterfaces.Columns.Add("body", $t.step_col_body) | Out-Null
  $dgInterfaces.Columns.Add("cont", $t.step_col_continue) | Out-Null
  $dgInterfaces.Columns.Add("skip", $t.step_col_skip) | Out-Null
  $dgInterfaces.Columns["name"].Width = 120
  $dgInterfaces.Columns["builtin"].Width = 90
  $dgInterfaces.Columns["method"].Width = 70
  $dgInterfaces.Columns["path"].Width = 200
  $dgInterfaces.Columns["rate"].Width = 90
  $dgInterfaces.Columns["codes"].Width = 110
  $dgInterfaces.Columns["extract"].Width = 130
  $dgInterfaces.Columns["headers"].Width = 130
  $dgInterfaces.Columns["body"].Width = 130
  $dgInterfaces.Columns["cont"].Width = 110
  $dgInterfaces.Columns["skip"].Width = 140
  $f.Controls.Add($dgInterfaces)

  $btnIfaceAdd = New-Object System.Windows.Forms.Button
  $btnIfaceAdd.Location = New-Object System.Drawing.Point(20, 658)
  $btnIfaceAdd.Size = New-Object System.Drawing.Size(80, 28)
  $btnIfaceAdd.Text = $t.add
  $f.Controls.Add($btnIfaceAdd)

  $btnIfaceDel = New-Object System.Windows.Forms.Button
  $btnIfaceDel.Location = New-Object System.Drawing.Point(108, 658)
  $btnIfaceDel.Size = New-Object System.Drawing.Size(80, 28)
  $btnIfaceDel.Text = $t.delete
  $f.Controls.Add($btnIfaceDel)

  $btnIfaceUp = New-Object System.Windows.Forms.Button
  $btnIfaceUp.Location = New-Object System.Drawing.Point(196, 658)
  $btnIfaceUp.Size = New-Object System.Drawing.Size(80, 28)
  $btnIfaceUp.Text = $t.up
  $f.Controls.Add($btnIfaceUp)

  $btnIfaceDown = New-Object System.Windows.Forms.Button
  $btnIfaceDown.Location = New-Object System.Drawing.Point(284, 658)
  $btnIfaceDown.Size = New-Object System.Drawing.Size(80, 28)
  $btnIfaceDown.Text = $t.down
  $f.Controls.Add($btnIfaceDown)

  $btnDepCheck = New-Object System.Windows.Forms.Button
  $btnDepCheck.Location = New-Object System.Drawing.Point(372, 658)
  $btnDepCheck.Size = New-Object System.Drawing.Size(130, 28)
  $btnDepCheck.Text = $t.dep_check_btn
  $f.Controls.Add($btnDepCheck)

  $btnSave = New-Object System.Windows.Forms.Button
  $btnSave.Location = New-Object System.Drawing.Point(970, 688)
  $btnSave.Size = New-Object System.Drawing.Size(80, 30)
  $btnSave.Text = $t.save
  $f.Controls.Add($btnSave)

  $btnCancel = New-Object System.Windows.Forms.Button
  $btnCancel.Location = New-Object System.Drawing.Point(1060, 688)
  $btnCancel.Size = New-Object System.Drawing.Size(80, 30)
  $btnCancel.Text = $t.cancel
  $f.Controls.Add($btnCancel)

  $loadFromPath = {
    if ([string]::IsNullOrWhiteSpace($tbPath.Text) -or -not (Test-Path $tbPath.Text)) { return }
    try {
      $cfg = Get-Content -LiteralPath $tbPath.Text -Raw -Encoding UTF8 | ConvertFrom-Json
      $dgScenarios.Rows.Clear()
      $dgPhases.Rows.Clear()
      if ($cfg.phases) {
        foreach ($p in $cfg.phases) {
          [void]$dgPhases.Rows.Add($p.name, $p.duration, $p.concurrency, $p.accessPolicyRps, $p.scenarioRef)
        }
      }

      if ($cfg.scenarios) {
        foreach ($sc in $cfg.scenarios) {
          $order = @()
          foreach ($it in @($sc.steps)) {
            if ($it -is [string]) {
              $v = S $it
              if ($v -ne "") { $order += $v }
            } else {
              $v = ""
              if (Has-Prop $it "interface") { $v = S $it.interface }
              elseif (Has-Prop $it "interfaceName") { $v = S $it.interfaceName }
              elseif (Has-Prop $it "name") { $v = S $it.name }
              if ($v -ne "") { $order += $v }
            }
          }
          [void]$dgScenarios.Rows.Add($sc.name, ($order -join ","))
        }
      }

      if ($dgScenarios.Rows.Count -eq 0 -and $cfg.steps) {
        $order = @()
        foreach ($s in @($cfg.steps)) {
          $nm = S $s.name
          if ($nm -ne "") { $order += $nm }
        }
        [void]$dgScenarios.Rows.Add("default", ($order -join ","))
      }

      $dgInterfaces.Rows.Clear()
      $sourceInterfaces = @()
      if ($cfg.interfaces) { $sourceInterfaces = @($cfg.interfaces) }
      elseif ($cfg.steps) { $sourceInterfaces = @($cfg.steps) }
      if ($sourceInterfaces.Count -gt 0) {
        foreach ($s in $sourceInterfaces) {
          $codes = ""
          if ($s.successCodes) { $codes = ($s.successCodes -join ",") }
          [void]$dgInterfaces.Rows.Add(
            $s.name, $s.builtin, $s.method, $s.path, $s.rateLimited,
            $codes, (Json-Compress $s.extract), (Json-Compress $s.headers),
            (Json-Compress $s.body), $s.continueOnFailure, $s.skipBusinessCodeCheck
          )
        }
      }
    } catch {
      [System.Windows.Forms.MessageBox]::Show([string]::Format($t.editor_parse_error, $_.Exception.Message), $t.err_title)
    }
  }

  $btnLoad.Add_Click({
    $picked = Open-FileDialog
    if ($picked) {
      $tbPath.Text = $picked
      & $loadFromPath
    }
  })

  $btnPickSave.Add_Click({
    $picked = Open-SaveScenarioDialog
    if ($picked) { $tbPath.Text = $picked }
  })

  $btnScenarioAdd.Add_Click({
    [void]$dgScenarios.Rows.Add("scenario", "")
  })
  $btnScenarioDel.Add_Click({
    if ($dgScenarios.SelectedRows.Count -gt 0) {
      foreach ($r in @($dgScenarios.SelectedRows)) {
        if (-not $r.IsNewRow) { $dgScenarios.Rows.RemoveAt($r.Index) }
      }
      return
    }
    if ($dgScenarios.CurrentCell) {
      $idx = $dgScenarios.CurrentCell.RowIndex
      if ($idx -ge 0 -and $idx -lt $dgScenarios.Rows.Count -and -not $dgScenarios.Rows[$idx].IsNewRow) {
        $dgScenarios.Rows.RemoveAt($idx)
      }
    }
  })

  $btnPhaseAdd.Add_Click({ [void]$dgPhases.Rows.Add("", "30s", (To-Int $tbConcurrency.Text 20), (To-Int $tbRps.Text 0), "") })
  $btnPhaseDel.Add_Click({
    if ($dgPhases.SelectedRows.Count -gt 0) {
      foreach ($r in @($dgPhases.SelectedRows)) {
        if (-not $r.IsNewRow) { $dgPhases.Rows.RemoveAt($r.Index) }
      }
      return
    }
    if ($dgPhases.CurrentCell) {
      $idx = $dgPhases.CurrentCell.RowIndex
      if ($idx -ge 0 -and $idx -lt $dgPhases.Rows.Count -and -not $dgPhases.Rows[$idx].IsNewRow) {
        $dgPhases.Rows.RemoveAt($idx)
      }
    }
  })

  $btnIfaceAdd.Add_Click({
    [void]$dgInterfaces.Rows.Add("api", "", "POST", "/controller/xxx", $false, "0", "{}", "{}", "{}", $false, $false)
  })
  $btnIfaceDel.Add_Click({
    if ($dgInterfaces.SelectedRows.Count -gt 0) {
      foreach ($r in @($dgInterfaces.SelectedRows)) {
        if (-not $r.IsNewRow) { $dgInterfaces.Rows.RemoveAt($r.Index) }
      }
      return
    }
    if ($dgInterfaces.CurrentCell) {
      $idx = $dgInterfaces.CurrentCell.RowIndex
      if ($idx -ge 0 -and $idx -lt $dgInterfaces.Rows.Count -and -not $dgInterfaces.Rows[$idx].IsNewRow) {
        $dgInterfaces.Rows.RemoveAt($idx)
      }
    }
  })
  $btnIfaceUp.Add_Click({
    if ($dgInterfaces.SelectedRows.Count -eq 0) { return }
    $idx = $dgInterfaces.SelectedRows[0].Index
    if ($idx -le 0) { return }
    Move-GridRow $dgInterfaces $idx ($idx - 1)
  })
  $btnIfaceDown.Add_Click({
    if ($dgInterfaces.SelectedRows.Count -eq 0) { return }
    $idx = $dgInterfaces.SelectedRows[0].Index
    if ($idx -ge ($dgInterfaces.Rows.Count - 2)) { return }
    Move-GridRow $dgInterfaces $idx ($idx + 1)
  })

  $runDepCheck = {
    $warns = Check-ScenarioDependencyWarnings $dgInterfaces $dgScenarios
    if (-not $warns -or $warns.Count -eq 0) {
      [System.Windows.Forms.MessageBox]::Show($t.dep_check_ok, $t.dep_check_title) | Out-Null
      return @()
    }
    $msg = $t.dep_check_warn + [Environment]::NewLine + "----------------" + [Environment]::NewLine + (($warns | Select-Object -First 30) -join [Environment]::NewLine)
    if ($warns.Count -gt 30) { $msg += [Environment]::NewLine + ("... +" + ($warns.Count - 30) + " more") }
    [System.Windows.Forms.MessageBox]::Show($msg, $t.dep_check_title) | Out-Null
    return $warns
  }

  $btnDepCheck.Add_Click({
    [void](& $runDepCheck)
  })

  $btnSave.Add_Click({
    try {
      if ([string]::IsNullOrWhiteSpace($tbPath.Text)) {
        $picked = Open-SaveScenarioDialog
        if ([string]::IsNullOrWhiteSpace($picked)) { return }
        $tbPath.Text = $picked
      }

      $modeValue = Get-ModeValue($cbMode.SelectedItem)
      $scenarioValue = Get-ScenarioValue($cbScenario.SelectedItem)
      $obj = [ordered]@{
        host               = S $tbHost.Text
        port               = (To-Int $tbPort.Text 60001)
        publicKey          = S $tbPub.Text
        csv                = S $tbCsv.Text
        duration           = S $tbDuration.Text
        concurrency        = (To-Int $tbConcurrency.Text 20)
        timeout            = S $tbTimeout.Text
        mode               = $modeValue
        scenario           = $scenarioValue
        insecure           = $cbInsecure.Checked
        precheck           = $cbPrecheck.Checked
        precheckTarget     = (To-Int $tbPreTarget.Text 500)
        precheckConcurrency= (To-Int $tbPreConc.Text 20)
        accessPolicyRps    = (To-Int $tbRps.Text 0)
      }
      if (-not [string]::IsNullOrWhiteSpace((S $tbUsername.Text))) {
        $obj.username = S $tbUsername.Text
      }

      $scenarios = @()
      foreach ($r in $dgScenarios.Rows) {
        if ($r.IsNewRow) { continue }
        $name = S $r.Cells["name"].Value
        if ($name -eq "") { continue }
        $orderText = S $r.Cells["order"].Value
        $stepRefs = @()
        if ($orderText -ne "") {
          $items = @($orderText.Split(",") | ForEach-Object { S $_ } | Where-Object { $_ -ne "" })
          foreach ($nm in $items) { $stepRefs += [ordered]@{ interface = $nm } }
        }
        $scenarios += [ordered]@{
          name = $name
          steps = $stepRefs
        }
      }
      if ($scenarios.Count -gt 0) { $obj.scenarios = $scenarios }

      $phases = @()
      foreach ($r in $dgPhases.Rows) {
        if ($r.IsNewRow) { continue }
        $name = S $r.Cells["name"].Value
        if ($name -eq "") { continue }
        $ph = [ordered]@{
          name = $name
          duration = S $r.Cells["duration"].Value
          concurrency = (To-Int $r.Cells["concurrency"].Value 1)
          accessPolicyRps = (To-Int $r.Cells["rps"].Value 0)
        }
        $sref = S $r.Cells["scenarioRef"].Value
        if ($sref -ne "") { $ph.scenarioRef = $sref }
        $phases += $ph
      }
      if ($phases.Count -gt 0) { $obj.phases = $phases }

      $interfaces = @()
      foreach ($r in $dgInterfaces.Rows) {
        if ($r.IsNewRow) { continue }
        $name = S $r.Cells["name"].Value
        if ($name -eq "") { continue }
        $st = [ordered]@{ name = $name }
        $builtin = S $r.Cells["builtin"].Value
        $method = S $r.Cells["method"].Value
        $path = S $r.Cells["path"].Value
        if ($builtin -ne "") { $st.builtin = $builtin }
        if ($method -ne "") { $st.method = $method }
        if ($path -ne "") { $st.path = $path }
        $st.rateLimited = (To-Bool $r.Cells["rate"].Value $false)
        $codes = S $r.Cells["codes"].Value
        if ($codes -ne "") {
          $st.successCodes = @($codes.Split(",") | ForEach-Object { S $_ } | Where-Object { $_ -ne "" })
        }
        $extract = S $r.Cells["extract"].Value
        if ($extract -ne "") { $st.extract = ($extract | ConvertFrom-Json) }
        $headers = S $r.Cells["headers"].Value
        if ($headers -ne "") { $st.headers = ($headers | ConvertFrom-Json) }
        $body = S $r.Cells["body"].Value
        if ($body -ne "") { $st.body = ($body | ConvertFrom-Json) }
        $st.continueOnFailure = (To-Bool $r.Cells["cont"].Value $false)
        $st.skipBusinessCodeCheck = (To-Bool $r.Cells["skip"].Value $false)
        $interfaces += $st
      }
      if ($interfaces.Count -gt 0) { $obj.interfaces = $interfaces }

      $scenarioRef = ""
      foreach ($p in $phases) {
        if ($p.scenarioRef) { $scenarioRef = S $p.scenarioRef; break }
      }
      if ($scenarioRef -eq "" -and $scenarios.Count -gt 0) { $scenarioRef = S $scenarios[0].name }
      if ($scenarioRef -ne "") { $obj.scenarioRef = $scenarioRef }

      $expandedSteps = Get-ExpandedStepsFromModel ([pscustomobject]$obj) $scenarioRef
      if ($expandedSteps.Count -eq 0 -and $interfaces.Count -gt 0) {
        $expandedSteps = @($interfaces)
      }
      if ($expandedSteps.Count -gt 0) { $obj.steps = $expandedSteps }

      $warns = Check-ScenarioDependencyWarnings $dgInterfaces $dgScenarios
      if ($warns -and $warns.Count -gt 0) {
        $msg = $t.dep_check_warn + [Environment]::NewLine + "----------------" + [Environment]::NewLine + (($warns | Select-Object -First 30) -join [Environment]::NewLine)
        if ($warns.Count -gt 30) { $msg += [Environment]::NewLine + ("... +" + ($warns.Count - 30) + " more") }
        $msg += [Environment]::NewLine + [Environment]::NewLine + $t.dep_check_continue
        $choice = [System.Windows.Forms.MessageBox]::Show($msg, $t.dep_check_title, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
        if ($choice -ne [System.Windows.Forms.DialogResult]::Yes) { return }
      }

      $json = $obj | ConvertTo-Json -Depth 30
      Set-Content -LiteralPath $tbPath.Text -Value $json -Encoding UTF8
      $tbScenario.Text = $tbPath.Text
      $logBox.AppendText(([string]::Format($t.scenario_saved, $tbPath.Text)) + [Environment]::NewLine)
      $f.DialogResult = [System.Windows.Forms.DialogResult]::OK
      $f.Close()
    } catch {
      [System.Windows.Forms.MessageBox]::Show([string]::Format($t.editor_parse_error, $_.Exception.Message), $t.err_title)
    }
  })

  $btnCancel.Add_Click({
    $f.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $f.Close()
  })

  & $loadFromPath
  [void]$f.ShowDialog($form)
}

function Apply-Language {
  $t = L
  $modeValue = Get-ModeValue($cbMode.SelectedItem)
  $scenarioValue = Get-ScenarioValue($cbScenario.SelectedItem)

  $form.Text = $t.title
  $tabExec.Text = $t.tab_exec
  $tabDesign.Text = $t.tab_design
  $gbRemoteExec.Text = ""
  $lblLang.Text = $t.language
  $cbRemoteMode.Text = $t.remote_mode
  $lblRemoteUrl.Text = $t.remote_url
  $lblPull.Text = $t.pull_interval
  $cbPull.Items.Clear()
  [void]$cbPull.Items.Add($t.pull_5s)
  [void]$cbPull.Items.Add($t.pull_10s)
  if ([string]$cbPull.SelectedItem -ne $t.pull_10s) { $cbPull.SelectedItem = $t.pull_5s }
  $lblHost.Text = $t.host
  $lblPort.Text = $t.port
  $lblCsv.Text = $t.csv
  $lblScenarioFile.Text = $t.scenario_file
  $lblScenarioHint.Text = $t.scenario_hint
  $btnCsv.Text = $t.browse
  $btnScenario.Text = $t.browse
  $btnScenarioDesign.Text = $t.scenario_design
  $btnDesignRefresh.Text = $t.preview_refresh
  $btnDesignAddPhase.Text = $t.design_add_phase
  $btnDesignDelPhase.Text = $t.design_del_phase
  $btnDesignAddStep.Text = $t.design_add_step
  $btnDesignDelStep.Text = $t.design_del_step
  $btnDesignUpStep.Text = $t.design_up_step
  $btnDesignDownStep.Text = $t.design_down_step
  $btnDesignSave.Text = $t.design_save
  $lblPhasesPreview.Text = $t.preview_phases
  $lblStepsPreview.Text = $t.interfaces_label
  $dgPhasesPreview.Columns["name"].HeaderText = $t.phase_col_name
  $dgPhasesPreview.Columns["duration"].HeaderText = $t.phase_col_duration
  $dgPhasesPreview.Columns["concurrency"].HeaderText = $t.phase_col_concurrency
  $dgPhasesPreview.Columns["rps"].HeaderText = $t.phase_col_rps
  $dgPhasesPreview.Columns["scenarioRef"].HeaderText = $t.phase_col_scenario_ref
  $dgStepsPreview.Columns["name"].HeaderText = $t.step_col_name
  $dgStepsPreview.Columns["builtin"].HeaderText = $t.step_col_builtin
  $dgStepsPreview.Columns["method"].HeaderText = $t.step_col_method
  $dgStepsPreview.Columns["path"].HeaderText = $t.step_col_path
  $dgStepsPreview.Columns["rate"].HeaderText = $t.step_col_rate
  $dgStepsPreview.Columns["codes"].HeaderText = $t.step_col_success_codes
  $dgStepsPreview.Columns["extract"].HeaderText = $t.step_col_extract
  $dgStepsPreview.Columns["headers"].HeaderText = $t.step_col_headers
  $dgStepsPreview.Columns["body"].HeaderText = $t.step_col_body
  $dgStepsPreview.Columns["cont"].HeaderText = $t.step_col_continue
  $dgStepsPreview.Columns["skip"].HeaderText = $t.step_col_skip
  $lblPub.Text = $t.public_key
  $lblDuration.Text = $t.duration
  $lblConcurrency.Text = $t.concurrency
  $lblTimeout.Text = $t.timeout
  $lblMode.Text = $t.mode
  $lblScenario.Text = $t.scenario
  $lblScenarioRef.Text = $t.scenario_ref
  $lblRps.Text = $t.ap_rps
  $lblUsername.Text = $t.username
  $lblPreTarget.Text = $t.pre_target
  $lblPreConc.Text = $t.pre_conc
  $cbInsecure.Text = $t.skip_tls
  $cbPrecheck.Text = $t.enable_precheck
  $btnRun.Text = $t.run
  $btnStopLocal.Text = $t.stop_local
  $btnOpen.Text = $t.open
  $btnImport.Text = $t.import
  $btnRemoteList.Text = $t.remote_list
  $btnRemoteStop.Text = $t.remote_stop
  $lblMetrics.Text = $t.metrics_title
  $gridMetrics.Columns["label"].HeaderText = $t.col_label
  $gridMetrics.Columns["samples"].HeaderText = $t.col_samples
  $gridMetrics.Columns["success"].HeaderText = $t.col_success
  $gridMetrics.Columns["fail"].HeaderText = $t.col_fail
  $gridMetrics.Columns["avg"].HeaderText = $t.col_avg
  $gridMetrics.Columns["min"].HeaderText = $t.col_min
  $gridMetrics.Columns["max"].HeaderText = $t.col_max
  $gridMetrics.Columns["stddev"].HeaderText = $t.col_std
  $gridMetrics.Columns["error"].HeaderText = $t.col_error
  $gridMetrics.Columns["tps"].HeaderText = $t.col_tps
  $gridMetrics.Columns["p95"].HeaderText = $t.col_p95
  $gridMetrics.Columns["p99"].HeaderText = $t.col_p99
  if ($gridMetrics.Rows.Count -eq 0) { Reset-MetricsGrid }
  if ([string]::IsNullOrWhiteSpace($script:lastOutputDir)) {
    $lblOut.Text = $t.last_none
  } else {
    $lblOut.Text = [string]::Format($t.last_output, $script:lastOutputDir)
  }
  BindModeCombo $cbMode $modeValue
  BindScenarioCombo $cbScenario $scenarioValue
  Refresh-ScenarioRefCombo
  Apply-Tooltips
}

function Show-Metrics([string]$sourcePath) {
  $t = L
  try {
    if ([string]::IsNullOrWhiteSpace($sourcePath)) {
      Reset-MetricsGrid
      return
    }

    $summaryFile = ""
    $outputDir = ""
    if (Test-Path $sourcePath) {
      $it = Get-Item -LiteralPath $sourcePath
      if ($it.PSIsContainer) {
        $outputDir = [string]$it.FullName
        $summaryFile = Join-Path $outputDir "summary.json"
      } else {
        $summaryFile = [string]$it.FullName
        $outputDir = Split-Path -Parent $summaryFile
      }
    } else {
      $outputDir = $sourcePath
      $summaryFile = Join-Path $outputDir "summary.json"
    }

    if (-not (Test-Path $summaryFile)) {
      Reset-MetricsGrid
      return
    }

    $obj = Get-Content -LiteralPath $summaryFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $gridMetrics.Rows.Clear()

    $total = [double]$obj.total_steps
    $failed = [double]$obj.failed_steps
    $overallErr = 0
    if ($total -gt 0) { $overallErr = ($failed / $total) * 100 }
    $overallAvg = "-"
    $overallMin = "-"
    $overallMax = "-"
    $overallStd = "-"
    [void]$gridMetrics.Rows.Add(
      $t.row_overall,
      [int]$obj.total_steps,
      [int]$obj.successful_steps,
      [int]$obj.failed_steps,
      $overallAvg,
      $overallMin,
      $overallMax,
      $overallStd,
      ("{0:N2}%" -f $overallErr),
      ("{0:N2}" -f [double]$obj.overall_rps),
      ("{0:N0}" -f [double]$obj.overall_p95_ms),
      ("{0:N0}" -f [double]$obj.overall_p99_ms)
    )

    if ($obj.steps) {
      foreach ($p in $obj.steps.PSObject.Properties) {
        $step = $p.Name
        $v = $p.Value
        $stepCount = [double]$v.count
        $stepFail = [double]$v.fail
        $stepErr = 0
        if ($stepCount -gt 0) { $stepErr = ($stepFail / $stepCount) * 100 }
        $stepAvg = "-"
        $stepMin = "-"
        $stepMax = "-"
        $stepStd = "-"
        [void]$gridMetrics.Rows.Add(
          $step,
          [int]$v.count,
          [int]$v.success,
          [int]$v.fail,
          $stepAvg,
          $stepMin,
          $stepMax,
          $stepStd,
          ("{0:N2}%" -f $stepErr),
          ("{0:N2}" -f [double]$v.rps),
          ("{0:N0}" -f [double]$v.p95_ms),
          ("{0:N0}" -f [double]$v.p99_ms)
        )
      }
    }
  } catch {
    Reset-MetricsGrid
    $gridMetrics.Rows[0].Cells["label"].Value = [string]::Format($t.metrics_fail, $_.Exception.Message)
  }
}

$cbLang.Add_SelectedIndexChanged({
  if ($cbLang.SelectedItem -eq $En.lang) { $script:lang = "en" } else { $script:lang = "zh" }
  Apply-Language
})

$btnOpen.Add_Click({
  $t = L
  if ($cbRemoteMode.Checked) {
    [System.Windows.Forms.MessageBox]::Show($t.remote_no_open, $t.info_title)
    return
  }
  if ([string]::IsNullOrWhiteSpace($script:lastOutputDir)) {
    [System.Windows.Forms.MessageBox]::Show($t.no_result, $t.info_title)
    return
  }
  if (Test-Path $script:lastOutputDir) {
    Start-Process explorer.exe $script:lastOutputDir | Out-Null
  } else {
    [System.Windows.Forms.MessageBox]::Show([string]::Format($t.folder_not_found, $script:lastOutputDir), $t.info_title)
  }
})

$btnScenarioDesign.Add_Click({
  Open-ScenarioEditor
  Refresh-DesignPreview
})

$btnDesignRefresh.Add_Click({
  Refresh-DesignPreview
})

$btnDesignAddPhase.Add_Click({
  [void]$dgPhasesPreview.Rows.Add("phase", "30s", (To-Int $tbConcurrency.Text 20), (To-Int $tbRps.Text 0), "")
})

$btnDesignDelPhase.Add_Click({
  if ($dgPhasesPreview.SelectedRows.Count -gt 0) {
    foreach ($r in @($dgPhasesPreview.SelectedRows)) {
      if (-not $r.IsNewRow) { $dgPhasesPreview.Rows.RemoveAt($r.Index) }
    }
    return
  }
  if ($dgPhasesPreview.CurrentCell) {
    $idx = $dgPhasesPreview.CurrentCell.RowIndex
    if ($idx -ge 0 -and $idx -lt $dgPhasesPreview.Rows.Count -and -not $dgPhasesPreview.Rows[$idx].IsNewRow) {
      $dgPhasesPreview.Rows.RemoveAt($idx)
    }
  }
})

$btnDesignAddStep.Add_Click({
  [void]$dgStepsPreview.Rows.Add("step", "", "POST", "/controller/xxx", $false, "0", "{}", "{}", "{}", $false, $false)
})

$btnDesignDelStep.Add_Click({
  if ($dgStepsPreview.SelectedRows.Count -gt 0) {
    foreach ($r in @($dgStepsPreview.SelectedRows)) {
      if (-not $r.IsNewRow) { $dgStepsPreview.Rows.RemoveAt($r.Index) }
    }
    return
  }
  if ($dgStepsPreview.CurrentCell) {
    $idx = $dgStepsPreview.CurrentCell.RowIndex
    if ($idx -ge 0 -and $idx -lt $dgStepsPreview.Rows.Count -and -not $dgStepsPreview.Rows[$idx].IsNewRow) {
      $dgStepsPreview.Rows.RemoveAt($idx)
    }
  }
})

$btnDesignUpStep.Add_Click({
  if ($dgStepsPreview.SelectedRows.Count -eq 0) { return }
  $idx = $dgStepsPreview.SelectedRows[0].Index
  if ($idx -le 0) { return }
  Move-GridRow $dgStepsPreview $idx ($idx - 1)
})

$btnDesignDownStep.Add_Click({
  if ($dgStepsPreview.SelectedRows.Count -eq 0) { return }
  $idx = $dgStepsPreview.SelectedRows[0].Index
  if ($idx -ge ($dgStepsPreview.Rows.Count - 2)) { return }
  Move-GridRow $dgStepsPreview $idx ($idx + 1)
})

$btnDesignSave.Add_Click({
  Save-DesignToScenarioFile
})

$btnImport.Add_Click({
  $t = L
  $picked = Open-SummaryDialog
  if ([string]::IsNullOrWhiteSpace($picked)) { return }
  $script:lastOutputDir = Split-Path -Parent $picked
  $lblOut.Text = [string]::Format($t.last_output, $script:lastOutputDir)
  Show-Metrics $picked
  $logBox.AppendText([string]::Format($t.imported_log, $picked) + [Environment]::NewLine)
})

$btnRemoteList.Add_Click({
  $t = L
  try {
    $base = (S $tbRemoteUrl.Text).TrimEnd("/")
    $resp = Invoke-RestMethod -Method Get -Uri ($base + "/api/run/list") -TimeoutSec 10
    if (-not $resp.jobs -or $resp.jobs.Count -eq 0) {
      [System.Windows.Forms.MessageBox]::Show($t.no_result, $t.info_title)
      return
    }

    $dlg = New-Object System.Windows.Forms.Form
    $dlg.Text = $t.remote_list
    $dlg.StartPosition = "CenterParent"
    $dlg.Size = New-Object System.Drawing.Size(760, 420)
    $dlg.Font = $form.Font

    $grid = New-Object System.Windows.Forms.DataGridView
    $grid.Location = New-Object System.Drawing.Point(15, 15)
    $grid.Size = New-Object System.Drawing.Size(715, 320)
    $grid.ReadOnly = $true
    $grid.AllowUserToAddRows = $false
    $grid.AllowUserToDeleteRows = $false
    $grid.RowHeadersVisible = $false
    $grid.SelectionMode = [System.Windows.Forms.DataGridViewSelectionMode]::FullRowSelect
    $grid.MultiSelect = $false
    $grid.AutoSizeColumnsMode = [System.Windows.Forms.DataGridViewAutoSizeColumnsMode]::Fill
    $grid.Columns.Add("job_id", "job_id") | Out-Null
    $grid.Columns.Add("status", "status") | Out-Null
    $grid.Columns.Add("started", "started_at") | Out-Null
    $grid.Columns.Add("finished", "finished_at") | Out-Null
    foreach ($j in $resp.jobs) {
      [void]$grid.Rows.Add([string]$j.job_id, [string]$j.status, [string]$j.started_at, [string]$j.finished_at)
    }
    $dlg.Controls.Add($grid)

    $btnAttach = New-Object System.Windows.Forms.Button
    $btnAttach.Location = New-Object System.Drawing.Point(560, 345)
    $btnAttach.Size = New-Object System.Drawing.Size(80, 28)
    $btnAttach.Text = "Attach"
    $dlg.Controls.Add($btnAttach)

    $btnClose = New-Object System.Windows.Forms.Button
    $btnClose.Location = New-Object System.Drawing.Point(650, 345)
    $btnClose.Size = New-Object System.Drawing.Size(80, 28)
    $btnClose.Text = $t.cancel
    $dlg.Controls.Add($btnClose)

    $btnAttach.Add_Click({
      if ($grid.SelectedRows.Count -eq 0) { return }
      $id = [string]$grid.SelectedRows[0].Cells["job_id"].Value
      if ([string]::IsNullOrWhiteSpace($id)) { return }
      $script:remoteJobId = $id
      $script:remoteLastLogs = ""
      $logBox.AppendText([string]::Format($t.remote_attached, $id) + [Environment]::NewLine)
      try { Poll-RemoteStatus } catch {}
      Start-RemotePolling
      $dlg.Close()
    })

    $btnClose.Add_Click({ $dlg.Close() })
    [void]$dlg.ShowDialog($form)
  } catch {
    $logBox.AppendText("[ERR] " + [string]::Format($t.remote_list_fail, $_.Exception.Message) + [Environment]::NewLine)
  }
})

$btnRemoteStop.Add_Click({
  $t = L
  if ([string]::IsNullOrWhiteSpace($script:remoteJobId)) {
    [System.Windows.Forms.MessageBox]::Show($t.remote_no_job, $t.info_title)
    return
  }
  try {
    $base = (S $tbRemoteUrl.Text).TrimEnd("/")
    $url = $base + "/api/run/" + $script:remoteJobId + "/stop"
    [void](Invoke-RestMethod -Method Post -Uri $url -TimeoutSec 10)
    $logBox.AppendText([string]::Format($t.remote_stopped, $script:remoteJobId) + [Environment]::NewLine)
    Start-RemotePolling
  } catch {
    $logBox.AppendText("[ERR] " + [string]::Format($t.remote_status_fail, $_.Exception.Message) + [Environment]::NewLine)
  }
})

$btnStopLocal.Add_Click({
  if ($cbRemoteMode.Checked) { return }
  if ($script:localProc -and -not $script:localProc.HasExited) {
    try {
      $script:localStopRequested = $true
      $script:localStopAt = Get-Date
      $btnStopLocal.Enabled = $false
      $pid = $script:localProc.Id
      $taskkill = Join-Path $env:SystemRoot "System32\taskkill.exe"
      if (Test-Path $taskkill) {
        $psiKill = New-Object System.Diagnostics.ProcessStartInfo
        $psiKill.FileName = $taskkill
        $psiKill.Arguments = "/PID $pid /T /F"
        $psiKill.UseShellExecute = $false
        $psiKill.CreateNoWindow = $true
        [void][System.Diagnostics.Process]::Start($psiKill)
      } else {
        Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
      }
      [void]$script:localLogQueue.Enqueue((L).local_stopped)
    } catch {
      try { Stop-Process -Id $script:localProc.Id -Force -ErrorAction SilentlyContinue } catch {}
      try { $script:localProc.Kill() } catch {}
    }
  }
})

$script:remoteTimer.Add_Tick({
  try {
    Poll-RemoteStatus
  } catch {
    $t = L
    $logBox.AppendText("[ERR] " + [string]::Format($t.remote_status_fail, $_.Exception.Message) + [Environment]::NewLine)
  }
})

$script:localUiTimer.Add_Tick({
  if ($script:localRunning -and $script:localProc) {
    try {
      if ($script:localProc.HasExited -and -not $script:localRunDone) {
        $script:localExitCode = $script:localProc.ExitCode
        $script:localRunDone = $true
      }
    } catch {
    }
  }

  if ($script:localRunning -and $script:localStopRequested -and $script:localProc -and -not $script:localRunDone) {
    try {
      if ($script:localStopAt -and ((New-TimeSpan -Start $script:localStopAt -End (Get-Date)).TotalSeconds -ge 5)) {
        try { Stop-Process -Id $script:localProc.Id -Force -ErrorAction SilentlyContinue } catch {}
        try { $script:localProc.Kill() } catch {}
      }
    } catch {
    }
  }

  $line = $null
  while ($script:localLogQueue.TryDequeue([ref]$line)) {
    if ($line -ne $null) {
      $logBox.AppendText([string]$line + [Environment]::NewLine)
    }
  }

  if ($script:localRunning -and $script:localRunDone) {
    $script:localUiTimer.Stop()
    Stop-LocalEventHandlers
    $script:localRunning = $false
    $script:localStopAt = $null
    $btnStopLocal.Enabled = $false

    $t = L
    if ($script:localStopRequested) {
      $logBox.AppendText([Environment]::NewLine + $t.local_stopped + [Environment]::NewLine)
      Show-Metrics $script:localOutputDir
    } elseif ($script:localExitCode -eq 0) {
      $logBox.AppendText([Environment]::NewLine + [string]::Format($t.done_log, $script:localOutputDir) + [Environment]::NewLine)
      Show-Metrics $script:localOutputDir
      [System.Windows.Forms.MessageBox]::Show($t.done_msg, $t.done_title)
    } else {
      $logBox.AppendText([Environment]::NewLine + [string]::Format($t.fail_log, $script:localExitCode) + [Environment]::NewLine)
      Show-Metrics $script:localOutputDir
      [System.Windows.Forms.MessageBox]::Show($t.fail_msg, $t.fail_title)
    }
    $btnRun.Enabled = $true
  }
})

$btnRun.Add_Click({
  $t = L
  try {
    $btnRun.Enabled = $false
    $btnStopLocal.Enabled = $false
    $logBox.Clear()
    Reset-MetricsGrid
    $logBox.AppendText($t.starting + [Environment]::NewLine)
    $script:localRunning = $false
    $script:localRunDone = $false
    $script:localExitCode = -1
    $script:localOutputDir = ""
    $script:localStopRequested = $false
    $script:localStopAt = $null
    $script:localUiTimer.Stop()
    Stop-LocalEventHandlers
    if (-not $cbRemoteMode.Checked) {
      Stop-RemotePolling
      $script:remoteJobId = ""
      $script:remoteLastLogs = ""
    }

    if ($cbRemoteMode.Checked) {
      $csvPath = S $tbCsv.Text
      if (-not (Test-Path $csvPath)) { throw "CSV not found: $csvPath" }
      $csvContent = Get-Content -LiteralPath $csvPath -Raw -Encoding UTF8
      $scenarioContent = ""
      $scenarioName = ""
      if (-not [string]::IsNullOrWhiteSpace((S $tbScenario.Text))) {
        $runtimeScenarioPath = Build-ScenarioRuntimeFile (S $tbScenario.Text)
        if (-not [string]::IsNullOrWhiteSpace($runtimeScenarioPath) -and (Test-Path $runtimeScenarioPath)) {
          $scenarioContent = Get-Content -LiteralPath $runtimeScenarioPath -Raw -Encoding UTF8
          $scenarioName = [System.IO.Path]::GetFileName($runtimeScenarioPath)
        }
      }

      $payload = [ordered]@{
        host                 = S $tbHost.Text
        port                 = (To-Int $tbPort.Text 60001)
        public_key           = S $tbPub.Text
        username             = S $tbUsername.Text
        duration             = S $tbDuration.Text
        concurrency          = (To-Int $tbConcurrency.Text 20)
        timeout              = S $tbTimeout.Text
        mode                 = (Get-ModeValue($cbMode.SelectedItem))
        scenario             = (Get-ScenarioValue($cbScenario.SelectedItem))
        insecure             = $cbInsecure.Checked
        precheck             = $cbPrecheck.Checked
        precheck_target      = (To-Int $tbPreTarget.Text 500)
        precheck_concurrency = (To-Int $tbPreConc.Text 20)
        access_policy_rps    = (To-Int $tbRps.Text 0)
        pull_interval_sec    = (Get-PullIntervalSec)
        csv_name             = [System.IO.Path]::GetFileName($csvPath)
        csv_content          = $csvContent
        scenario_name        = $scenarioName
        scenario_content     = $scenarioContent
      }
      $base = (S $tbRemoteUrl.Text).TrimEnd("/")
      $startUrl = $base + "/api/run/start"
      $resp = Invoke-RestMethod -Method Post -Uri $startUrl -Body ($payload | ConvertTo-Json -Depth 40) -ContentType "application/json" -TimeoutSec 30
      $script:remoteJobId = [string]$resp.job_id
      $script:remoteLastLogs = ""
      $logBox.AppendText([string]::Format($t.remote_job_started, $script:remoteJobId) + [Environment]::NewLine)
      if ($resp.command) {
        $logBox.AppendText([string]::Format($t.cmd_line, [string]$resp.command) + [Environment]::NewLine)
      }
      Start-RemotePolling
      return
    }
    $btnStopLocal.Enabled = $true

    if (-not (Test-Path $goExe)) { throw [string]::Format($t.go_not_found, $goExe) }
    if (-not (Test-Path (Join-Path $workdir $mainGo))) { throw [string]::Format($t.main_not_found, $mainGo) }

    $ts = Get-Date -Format "yyyyMMdd-HHmmss"
    $outputDir = Join-Path (Join-Path $workdir "..\results") ("quic-gui-" + $ts)
    $outputDir = [System.IO.Path]::GetFullPath($outputDir)
    $script:lastOutputDir = $outputDir
    $lblOut.Text = [string]::Format($t.last_output, $outputDir)

    $modeValue = Get-ModeValue($cbMode.SelectedItem)
    $scenarioValue = Get-ScenarioValue($cbScenario.SelectedItem)

    $args = @(
      "run", $mainGo,
      "-host=$(S $tbHost.Text)",
      "-port=$(S $tbPort.Text)",
      "-csv=$(S $tbCsv.Text)",
      "-public-key=$(S $tbPub.Text)",
      "-duration=$(S $tbDuration.Text)",
      "-concurrency=$(S $tbConcurrency.Text)",
      "-timeout=$(S $tbTimeout.Text)",
      "-mode=$modeValue",
      "-scenario=$scenarioValue",
      "-insecure=$($cbInsecure.Checked.ToString().ToLower())",
      "-precheck=$($cbPrecheck.Checked.ToString().ToLower())",
      "-precheck-target=$(S $tbPreTarget.Text)",
      "-precheck-concurrency=$(S $tbPreConc.Text)",
      "-access-policy-rps=$(S $tbRps.Text)",
      "-output=$outputDir"
    )
    $runtimeScenarioPath = ""
    if (-not [string]::IsNullOrWhiteSpace((S $tbUsername.Text))) {
      $args += "-username=$(S $tbUsername.Text)"
    }
    if (-not [string]::IsNullOrWhiteSpace((S $tbScenario.Text))) {
      $runtimeScenarioPath = Build-ScenarioRuntimeFile (S $tbScenario.Text)
      $args += "-scenario-file=$runtimeScenarioPath"
    }
    $cmdText = '"' + $goExe + '" ' + (Build-Args $args)
    $logBox.AppendText([string]::Format($t.cmd_line, $cmdText) + [Environment]::NewLine + [Environment]::NewLine)

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $goExe
    $psi.WorkingDirectory = $workdir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.Arguments = Build-Args $args

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    $proc.EnableRaisingEvents = $true
    if (-not $proc.Start()) { throw "failed to start process" }

    $script:localProc = $proc
    $script:localRunning = $true
    $script:localRunDone = $false
    $script:localOutputDir = $outputDir
    $sidBase = "quic-local-" + [guid]::NewGuid().ToString("N")
    $script:localOutEventId = $sidBase + "-out"
    $script:localErrEventId = $sidBase + "-err"
    $script:localExitEventId = $sidBase + "-exit"

    Register-ObjectEvent -InputObject $proc -EventName OutputDataReceived -SourceIdentifier $script:localOutEventId -Action {
      if ($EventArgs.Data -ne $null) {
        [void]$script:localLogQueue.Enqueue([string]$EventArgs.Data)
      }
    } | Out-Null
    Register-ObjectEvent -InputObject $proc -EventName ErrorDataReceived -SourceIdentifier $script:localErrEventId -Action {
      if ($EventArgs.Data -ne $null) {
        [void]$script:localLogQueue.Enqueue("[ERR] " + [string]$EventArgs.Data)
      }
    } | Out-Null
    Register-ObjectEvent -InputObject $proc -EventName Exited -SourceIdentifier $script:localExitEventId -Action {
      $script:localExitCode = $Event.Sender.ExitCode
      $script:localRunDone = $true
    } | Out-Null

    $proc.BeginOutputReadLine()
    $proc.BeginErrorReadLine()
    $script:localUiTimer.Start()
    return
  } catch {
    $btnStopLocal.Enabled = $false
    if ($cbRemoteMode.Checked) {
      $logBox.AppendText("[FATAL] " + [string]::Format($t.remote_start_fail, $_.Exception.Message) + [Environment]::NewLine)
    } else {
      $logBox.AppendText("[FATAL] " + $_.Exception.Message + [Environment]::NewLine)
    }
    if ($script:lang -eq "zh") {
      [System.Windows.Forms.MessageBox]::Show($Zh.popup_run_fail, $Zh.err_title)
    } else {
      [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, $En.err_title)
    }
  } finally {
    if (-not $script:localRunning) { $btnStopLocal.Enabled = $false }
    if ((-not $cbRemoteMode.Checked -and -not $script:localRunning) -or ($cbRemoteMode.Checked -and [string]::IsNullOrWhiteSpace($script:remoteJobId))) {
      $btnRun.Enabled = $true
    }
  }
})

Apply-Language
Refresh-DesignPreview
[void]$form.ShowDialog()
