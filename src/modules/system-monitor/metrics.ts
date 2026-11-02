import type { HardwareKind, HistoryPoint, MonitorHardware, MonitorSensor } from './types';

export function finiteValue(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function formatMetric(value: number | null | undefined, unit = ''): { value: string; unit: string } {
  const number = finiteValue(value);
  if (number === null) return { value: '—', unit };
  if (unit === 'B/s' || unit === 'B') {
    const suffix = unit === 'B/s' ? '/s' : '';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const index = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(1, Math.abs(number))) / 10)));
    const scaled = number / 1024 ** index;
    return { value: scaled.toLocaleString('zh-CN', { maximumFractionDigits: index === 0 ? 0 : 1 }), unit: units[index] + suffix };
  }
  if (unit === 'MHz' && number >= 1000) return { value: (number / 1000).toFixed(2), unit: 'GHz' };
  return { value: number.toLocaleString('zh-CN', { maximumFractionDigits: unit === '%' || unit === 'RPM' || unit === 'FPS' ? 0 : 1 }), unit };
}

export function primaryMetric(device: MonitorHardware): MonitorSensor {
  if (device.kind === 'network') {
    const throughput = device.sensors.filter((sensor) => sensor.unit === 'B/s');
    return throughput.find((sensor) => /download|receive|received|downlink|下载|接收/i.test(sensor.label))
      ?? throughput[0]
      ?? { id: 'network', label: '网络速率', value: null, unit: 'B/s' };
  }
  return { id: 'load', label: device.kind === 'memory' || device.kind === 'storage' ? '使用率' : '占用率', value: device.load_percent, unit: '%' };
}

/** Choose actual LHM/native readings by meaning, independent of enumeration order. */
export function summarySensors(device: MonitorHardware): MonitorSensor[] {
  const ordered = [...device.sensors].sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }) || a.id.localeCompare(b.id));
  const selected: MonitorSensor[] = [];
  const add = (sensor: MonitorSensor | undefined) => {
    if (sensor && !selected.some((item) => item.id === sensor.id)) selected.push(sensor);
  };
  const named = (units: string[], names: string[]) => {
    for (const name of names) {
      const match = ordered.find((sensor) => units.includes(sensor.unit) && sensor.label === name);
      if (match) return match;
    }
    return undefined;
  };
  const firstUnit = (unit: string) => ordered.find((sensor) => sensor.unit === unit);
  const memoryUnits = ['GiB', 'MiB'];

  if (device.kind === 'cpu') {
    add(named(['W'], ['CPU Package', 'Package', 'CPU Cores']) ?? firstUnit('W'));
    const aggregateClock = named(['MHz'], ['CPU Core Average', 'Core Average', 'CPU Cores', 'CPU Core', 'CPU Clock']);
    if (aggregateClock) add(aggregateClock);
    else {
      // Hybrid CPUs report P/E cores separately. Keep their real core names instead of
      // relabelling an individual core (or an invented average) as the CPU frequency.
      const performanceCore = ordered.find((sensor) => sensor.unit === 'MHz' && /^P-Core #\d+/.test(sensor.label));
      const efficiencyCore = ordered.find((sensor) => sensor.unit === 'MHz' && /^E-Core #\d+/.test(sensor.label));
      add(performanceCore);
      add(efficiencyCore);
      if (!performanceCore && !efficiencyCore)
        add(ordered.find((sensor) => sensor.unit === 'MHz' && /^(?:CPU )?Core #\d+/.test(sensor.label)));
    }
    add(named(['RPM'], ['CPU Fan', 'CPU']) ?? firstUnit('RPM'));
    add(named(['°C'], ['CPU Package', 'CPU (Tctl/Tdie)', 'CPU (Tdie)', 'Core Average', 'CPU Core Average']));
  } else if (device.kind === 'gpu') {
    add(named(memoryUnits, ['GPU Memory Used', 'GPU Memory Used (Dedicated)', 'D3D Dedicated Memory Used']));
    add(named(memoryUnits, ['GPU Memory Total', 'GPU Memory Total (Dedicated)', 'GPU Memory Free']));
    add(named(['MHz'], ['GPU Core', 'GPU Clock']));
    add(named(['W'], ['GPU Package', 'GPU Power', 'GPU Core', 'Total Board Power']) ?? firstUnit('W'));
    add(named(['RPM'], ['GPU Fan', 'GPU Fan 1']) ?? firstUnit('RPM'));
    add(named(memoryUnits, ['D3D Shared Memory Used', 'GPU Shared Memory Used']));
  } else if (device.kind === 'memory') {
    add(named(memoryUnits, ['已用内存', 'Memory Used']));
    add(named(memoryUnits, ['内存总量', 'Memory Total']));
    add(named(memoryUnits, ['可用内存', 'Memory Available']));
  } else if (device.kind === 'network') {
    add(named(['B/s'], ['下载速度', 'Download Speed']));
    add(named(['B/s'], ['上传速度', 'Upload Speed']));
    add(named(memoryUnits, ['累计接收', 'Data Downloaded']));
    add(named(memoryUnits, ['累计发送', 'Data Uploaded']));
  } else if (device.kind === 'storage') {
    add(named(['B/s'], ['读取速度', 'Read Rate']));
    add(named(['B/s'], ['写入速度', 'Write Rate']));
    add(named(memoryUnits, ['已用容量']));
    add(named(memoryUnits, ['总容量']));
    add(named(memoryUnits, ['可用容量']));
    add(named(['°C'], ['Temperature', 'Composite Temperature']) ?? firstUnit('°C'));
    add(named(['%'], ['Remaining Life']));
  } else {
    add(firstUnit('°C'));
    add(firstUnit('RPM'));
    add(firstUnit('W'));
  }
  return selected;
}

/** Translate summary copy only; sensor identity, raw titles and expanded details stay intact. */
export function summaryLabel(sensor: MonitorSensor, kind: HardwareKind): string {
  const { label, unit } = sensor;
  if (unit === 'W') {
    if (label === 'CPU Package' || (kind === 'cpu' && label === 'Package')) return 'CPU 封装功耗';
    if (label === 'CPU Cores') return 'CPU 核心功耗';
    if (['GPU Package', 'GPU Power', 'Total Board Power'].includes(label)) return 'GPU 功耗';
    if (label === 'GPU Core') return 'GPU 核心功耗';
  }
  if (unit === '°C') {
    if (label === 'CPU Package') return 'CPU 封装温度';
    if (label === 'GPU Core') return 'GPU 核心温度';
    if (['CPU Core Average', 'Core Average'].includes(label)) return '平均核心温度';
    if (label === 'CPU (Tctl/Tdie)') return 'CPU 温度（Tctl/Tdie）';
    if (label === 'CPU (Tdie)') return 'CPU 温度（Tdie）';
    if (['Temperature', 'Composite Temperature'].includes(label)) return '温度';
  }
  if (unit === 'MHz') {
    if (['CPU Core Average', 'Core Average'].includes(label)) return '平均核心频率';
    if (kind === 'gpu' && ['GPU Core', 'GPU Clock'].includes(label)) return '核心频率';
    if (kind === 'cpu' && ['CPU Cores', 'CPU Core', 'CPU Clock'].includes(label)) return 'CPU 频率';
    if (/^(?:(?:P|E)-Core|(?:CPU )?Core) #\d+/.test(label)) return `${label} 频率`;
  }
  if (unit === 'RPM') {
    if (label === 'CPU Fan' || (kind === 'cpu' && label === 'CPU')) return 'CPU 风扇转速';
    if (label === 'GPU Fan') return 'GPU 风扇转速';
    const numberedFan = /^GPU Fan (\d+)$/.exec(label);
    if (numberedFan) return `风扇 ${numberedFan[1]} 转速`;
  }
  const labels: Record<string, string> = {
    'GPU Memory Used': '显存已用',
    'GPU Memory Used (Dedicated)': '显存已用',
    'D3D Dedicated Memory Used': '专用显存已用',
    'GPU Memory Total': '显存总量',
    'GPU Memory Total (Dedicated)': '显存总量',
    'GPU Memory Free': '可用显存',
    'D3D Shared Memory Used': '共享显存已用',
    'GPU Shared Memory Used': '共享显存已用',
    'Memory Used': '已用内存',
    'Memory Total': '内存总量',
    'Memory Available': '可用内存',
    'Download Speed': '下载速度',
    'Upload Speed': '上传速度',
    'Data Downloaded': '累计接收',
    'Data Uploaded': '累计发送',
    'Read Rate': '读取速度',
    'Write Rate': '写入速度',
    'Remaining Life': '剩余寿命',
  };
  return labels[label] ?? label;
}

/** Preserve missing samples as gaps; never bridge a collector restart or a stalled interval. */
export function chartPaths(points: HistoryPoint[], percent: boolean): { paths: string[]; latest: [number, number] | null } {
  const end = points.at(-1)?.at ?? 0;
  const start = end - 59000;
  const valid = points.filter((point) => point.at >= start);
  const ceiling = percent ? 100 : Math.max(1, ...valid.map((point) => finiteValue(point.value) ?? 0));
  const paths: string[] = [];
  let path = '';
  let previousAt: number | null = null;
  let latest: [number, number] | null = null;
  for (const point of valid) {
    const value = finiteValue(point.value);
    if (value === null || (previousAt !== null && point.at - previousAt > 3500)) {
      if (path) paths.push(path);
      path = '';
    }
    if (value === null) { previousAt = null; latest = null; continue; }
    const x = Math.max(0, Math.min(240, (point.at - start) / 59000 * 240));
    const y = 52 - Math.max(0, Math.min(1, value / ceiling)) * 48;
    path += `${path ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
    previousAt = point.at;
    latest = [x, y];
  }
  if (path) paths.push(path);
  return { paths, latest };
}
