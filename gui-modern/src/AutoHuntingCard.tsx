import React, { useState } from 'react';
import { Card, Form, InputNumber, Switch, Button, Tag, Space, Alert, Typography } from 'antd';
import { AimOutlined, ThunderboltOutlined, SafetyCertificateOutlined, StopOutlined } from '@ant-design/icons';
import { evaluateHuntingStep, type HuntingDecision } from './autoHunting';

const { Text, Paragraph } = Typography;

interface AutoHuntingCardProps {
  currentConcurrency: number;
  onApplyTargetConcurrency?: (target: number) => void;
}

export const AutoHuntingCard: React.FC<AutoHuntingCardProps> = ({
  currentConcurrency,
  onApplyTargetConcurrency,
}) => {
  const [enabled, setEnabled] = useState(false);
  const [maxErrorRate, setMaxErrorRate] = useState(1.0);
  const [maxP95Ms, setMaxP95Ms] = useState(1500);
  const [maxCpu, setMaxCpu] = useState(85);
  const [stepSize, setStepSize] = useState(100);
  const [huntingState, setHuntingState] = useState<'idle' | 'hunting' | 'tripped' | 'finished'>('idle');
  const [lastDecision, setLastDecision] = useState<HuntingDecision | null>(null);

  const simulateStepProbe = () => {
    setHuntingState('hunting');
    const isMockHigh = currentConcurrency >= 1500;
    const mockStepResult = {
      concurrency: currentConcurrency || 500,
      errorRate: isMockHigh ? 0.03 : 0.001,
      p95LatencyMs: isMockHigh ? 1800 : 260,
      cpuUsagePercent: isMockHigh ? 89 : 45,
      memoryUsagePercent: 60,
    };

    const decision = evaluateHuntingStep(
      mockStepResult,
      {
        maxErrorRate: maxErrorRate / 100,
        maxP95LatencyMs: maxP95Ms,
        maxCpuUsagePercent: maxCpu,
        maxMemoryUsagePercent: 90,
      },
      stepSize,
      20,
      Math.max(0, currentConcurrency - stepSize)
    );

    setLastDecision(decision);
    if (decision.action === 'trip_cliff') {
      setHuntingState('tripped');
    } else {
      setHuntingState('finished');
      if (onApplyTargetConcurrency && decision.nextConcurrency) {
        onApplyTargetConcurrency(decision.nextConcurrency);
      }
    }
  };

  return (
    <Card
      size='small'
      title={
        <Space>
          <AimOutlined style={{ color: '#1677ff' }} />
          <span>无人值守极限自适应探底 (Auto-Hunting & Cliff Protection)</span>
          <Tag color='blue'>智能化加压</Tag>
        </Space>
      }
      extra={
        <Switch
          checkedChildren='已开启探底'
          unCheckedChildren='手动加压'
          checked={enabled}
          onChange={setEnabled}
        />
      }
      style={{ marginBottom: 16, borderColor: enabled ? '#91caff' : undefined }}
    >
      <Paragraph type='secondary' style={{ marginBottom: 12, fontSize: 13 }}>
        设定安全水位红线（错误率、P95延迟、网关CPU），由调度引擎自适应梯度加压。
        在逼近拐点时自动微步收敛，触碰红线时瞬间触发安全熔断刹车，探明系统崩溃临界点。
      </Paragraph>

      {enabled && (
        <>
          <Form layout='inline' size='small' style={{ rowGap: 8, marginBottom: 12 }}>
            <Form.Item label='错误率红线 (%)'>
              <InputNumber
                min={0.1}
                max={20}
                step={0.1}
                value={maxErrorRate}
                onChange={v => setMaxErrorRate(v || 1.0)}
                style={{ width: 85 }}
              />
            </Form.Item>
            <Form.Item label='P95 延迟阈值 (ms)'>
              <InputNumber
                min={100}
                max={10000}
                step={100}
                value={maxP95Ms}
                onChange={v => setMaxP95Ms(v || 1500)}
                style={{ width: 95 }}
              />
            </Form.Item>
            <Form.Item label='CPU 崩溃线 (%)'>
              <InputNumber
                min={50}
                max={99}
                step={5}
                value={maxCpu}
                onChange={v => setMaxCpu(v || 85)}
                style={{ width: 85 }}
              />
            </Form.Item>
            <Form.Item label='自适应步长 (人)'>
              <InputNumber
                min={10}
                max={1000}
                step={50}
                value={stepSize}
                onChange={v => setStepSize(v || 100)}
                style={{ width: 85 }}
              />
            </Form.Item>
            <Form.Item>
              <Button
                type='primary'
                icon={<ThunderboltOutlined />}
                onClick={simulateStepProbe}
                loading={huntingState === 'hunting'}
              >
                探底下一阶
              </Button>
            </Form.Item>
          </Form>

          {lastDecision && (
            <Alert
              type={lastDecision.isSafe ? 'info' : 'warning'}
              showIcon
              icon={lastDecision.isSafe ? <SafetyCertificateOutlined /> : <StopOutlined />}
              message={
                lastDecision.isSafe ? (
                  <Space>
                    <Text strong>安全水位健康，允许梯度递增：</Text>
                    <span>推荐下一目标并发为 <strong>{lastDecision.nextConcurrency}</strong> 人</span>
                  </Space>
                ) : (
                  <Space direction='vertical' style={{ width: '100%' }}>
                    <div>
                      <Text strong type='danger'>触碰性能破坏拐点 (Cliff Point: {lastDecision.cliffPoint} 人)！</Text>
                      <span style={{ marginLeft: 8 }}>已触发安全熔断刹车，回退至极限安全容量：<strong>{lastDecision.safeCapacityLimit}</strong> 人</span>
                    </div>
                    <div>
                      {lastDecision.violatedReasons.map((reason, idx) => (
                        <Tag color='error' key={idx}>{reason}</Tag>
                      ))}
                    </div>
                  </Space>
                )
              }
              style={{ marginTop: 8 }}
            />
          )}
        </>
      )}
    </Card>
  );
};
