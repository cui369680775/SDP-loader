import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Form,
  Input,
  InputNumber,
  Layout,
  Menu,
  Modal,
  Row,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message
} from "antd";
import type { AppModel, InterfaceTemplate, ResultRow, ScenarioModel, ScenarioStep } from "./types";
import { loadModel, saveModel } from "./storage";
import { JMX_DEFAULT_TEMPLATES } from "./defaults_jmx";
import { parseJmxPreviewV2 } from "./jmx_import_v2";

export default function AppShellJmxV7() {
  return <div />;
}
