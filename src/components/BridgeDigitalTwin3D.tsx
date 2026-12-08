import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import {
  Activity,
  AlertTriangle,
  BarChart2,
  Bell,
  Box,
  Car,
  ChevronDown,
  ChevronUp,
  Compass,
  FileBox,
  Film,
  Layers,
  MapPin,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Sliders,
  Tag,
  Thermometer,
  Waves,
} from 'lucide-react';
import { deriveBridgeMetrics, getSensorAlias } from '../lib/sensorMapping';
import { useTwinStore } from '../store/twinStore';
import { createCompositeTrafficFleet } from '../three/vehicleBuilder';
import {
  AlertRecord,
  BridgeModel,
  HeatmapMode,
  SensorDefinition,
  TelemetryReading,
  VehicleRoutingState,
} from '../types/infraguard';
import { ImportBridgeModal } from './ImportBridgeModal';

interface BridgeDigitalTwin3DProps {
  bridge: BridgeModel;
  sensors: SensorDefinition[];
  readings: TelemetryReading[];
  alerts?: AlertRecord[];
  vehicleRouting?: VehicleRoutingState | null;
  selectedSensorId: string | null;
  onSelectSensor: (sensorId: string) => void;
  playbackSpeed: number;
  onChangePlaybackSpeed?: (speed: number) => void;
  darkMode: boolean;
  compact?: boolean;
}

type CameraPresetKey = 'overview' | 'front' | 'side' | 'midspan' | 'pylon' | 'pier' | 'plan';

const CAMERA_PRESETS: Record<
  CameraPresetKey,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  overview: { label: 'Overview', pos: [18, 10.5, 22], target: [0, 1.5, 0] },
  front: { label: 'Elevation', pos: [0, 5.2, 26], target: [0, 1.4, 0] },
  side: { label: 'Profile', pos: [28, 6.2, 0.2], target: [0, 1.2, 0] },
  midspan: { label: 'Midspan', pos: [0, 4.5, 11], target: [0, 1.0, 0] },
  pylon: { label: 'Pylon', pos: [-12, 8.5, 11], target: [-6.5, 4.0, 0] },
  pier: { label: 'Scour', pos: [12, 1.2, 12], target: [6.5, -1.8, 0] },
  plan: { label: 'Plan', pos: [0, 28, 0.1], target: [0, 0, 0] },
};

const HEATMAP_MODES: Array<{ id: HeatmapMode; label: string }> = [
  { id: 'health', label: 'Health' },
  { id: 'vibration', label: 'Vibration' },
  { id: 'strain', label: 'Strain' },
  { id: 'load', label: 'Load' },
  { id: 'temperature', label: 'Thermal' },
];

const SPEEDS = [0.25, 0.5, 1, 2, 5, 10];

const ZONE_BOUNDS = [
  { zoneId: 'Z1-DECK-NORTH', short: 'Z1 Deck', xCenter: -11.0, width: 5.5, height: 2.2 },
  { zoneId: 'Z2-DRAINAGE', short: 'Z2 Drain', xCenter: -5.5, width: 5.0, height: 2.0 },
  { zoneId: 'Z3-MIDSPAN', short: 'Z3 Midspan', xCenter: 0.0, width: 5.8, height: 2.4 },
  { zoneId: 'Z4-PYLON-WEST', short: 'Z4 Pylon', xCenter: -6.5, width: 3.0, height: 9.2 },
  { zoneId: 'Z5-ABUTMENT-EAST', short: 'Z5 Abutment', xCenter: 11.0, width: 5.5, height: 2.2 },
  { zoneId: 'Z6-PIER-SOUTH', short: 'Z6 Pier', xCenter: 5.8, width: 5.0, height: 4.5 },
];

const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _vecTmp = new THREE.Vector3();
const _projVec = new THREE.Vector3();
const _stressColor = new THREE.Color();
const _stressSteelTarget = new THREE.Color(0xef4444);
const _stressConcreteTarget = new THREE.Color(0xf59e0b);

function createWaterSurfaceTexture(maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0d3b54';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 420; i++) {
    const x = (i * 97) % 512;
    const y = (i * 53) % 512;
    const len = 18 + (i % 40);
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(186, 230, 253, 0.16)' : 'rgba(56, 189, 248, 0.10)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + 6, y + len * 0.35, x - 6, y + len * 0.65, x, y + len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 5);
  tex.anisotropy = maxAniso;
  return tex;
}

function drawGantrySignCanvas(
  canvas: HTMLCanvasElement,
  routing: VehicleRoutingState | null | undefined,
  topAlert: AlertRecord | undefined,
  metrics: { vibrationG: number; displacementMm: number; rainWetPct?: number }
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  const isClosed = routing?.mode === 'NO_VEHICLES_CLOSED' || routing?.maintenance_mode;
  const isEmergencyOnly = routing?.mode === 'EMERGENCY_ONLY';
  const isLightOnly = routing?.mode === 'LIGHT_ONLY';
  const isCritical = isClosed || isEmergencyOnly || topAlert?.severity === 'CRITICAL';

  // Deep LED matrix backing
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, w, h);

  // Outer warning border frame
  const accent = isClosed
    ? '#ef4444'
    : isEmergencyOnly
    ? '#f97316'
    : isLightOnly
    ? '#f59e0b'
    : isCritical
    ? '#ef4444'
    : '#10b981';

  ctx.strokeStyle = accent;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, w - 16, h - 16);

  // Header severity ribbon
  ctx.fillStyle = isClosed
    ? '#7f1d1d'
    : isEmergencyOnly
    ? '#7c2d12'
    : isLightOnly
    ? '#78350f'
    : '#064e3b';
  ctx.fillRect(16, 16, w - 32, 66);

  // Badge + Header copy
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  const headerTag = isClosed
    ? 'CRITICAL LOCKOUT · BRIDGE CLOSED TO ALL TRAFFIC'
    : isEmergencyOnly
    ? 'CYCLONE / FLOOD EMERGENCY · EMERGENCY VEHICLES ONLY'
    : isLightOnly
    ? 'HIGH VIBRATION ALERT · LIGHT VEHICLES ONLY (MAX 35 KM/H)'
    : topAlert
    ? `${topAlert.severity} SENSOR ALERT · ${topAlert.zone_id}`
    : 'INFRAGUARD SMART BRIDGE · ALL LANES OPEN (60 KM/H)';
  ctx.fillText(headerTag.slice(0, 56), 34, 49);

  // Main giant gantry message
  ctx.fillStyle = isClosed
    ? '#fca5a5'
    : isEmergencyOnly
    ? '#fdba74'
    : isLightOnly
    ? '#fde68a'
    : '#6ee7b7';
  ctx.font = 'bold 52px "Plus Jakarta Sans", sans-serif';
  const headline = routing?.gantry_headline || 'ALL LANES OPEN · NORMAL TRAFFIC FLOW';
  ctx.fillText(headline.slice(0, 38), 34, 148);

  // Rule & live telemetry line
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 26px "JetBrains Mono", monospace';
  const subline = routing?.gantry_subline || 'SENSORS NOMINAL · REAL-TIME SYNC ACTIVE';
  ctx.fillText(subline.slice(0, 62), 34, 214);

  // Right-side telemetry/speed limit pill box inside LED matrix
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(w - 280, 96, 246, 198);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(w - 280, 96, 246, 198);

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px "JetBrains Mono", monospace';
  ctx.fillText('SPEED LIMIT', w - 258, 126);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 64px "JetBrains Mono", monospace';
  const spdText = isClosed ? '0' : `${routing?.speed_limit_kmh ?? 60}`;
  ctx.fillText(`${spdText} KM/H`, w - 258, 188);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 18px "JetBrains Mono", monospace';
  ctx.fillText(`VIB ${metrics.vibrationG}g · ${metrics.displacementMm}mm`, w - 258, 254);

  // Bottom incident footer
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 20px "JetBrains Mono", monospace';
  const incidentStr = topAlert
    ? `ACTIVE ALARM: ${topAlert.alert_id} (${topAlert.cause})`
    : `RULE REASON: ${routing?.reason || 'Nominal bridge parameters'}`;
  ctx.fillText(incidentStr.slice(0, 68), 34, 274);
}

function createRoadTexture(maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#262b33';
  ctx.fillRect(0, 0, 512, 128);

  for (let i = 0; i < 1800; i++) {
    const x = (i * 73) % 512;
    const y = (i * 41) % 128;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2, 2);
  }

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 10, 512, 3);
  ctx.fillRect(0, 115, 512, 3);

  ctx.fillStyle = '#fbbf24';
  for (let x = 0; x < 512; x += 48) {
    ctx.fillRect(x, 62, 26, 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(6, 1);
  tex.anisotropy = maxAniso;
  return tex;
}

function getZoneFromX(x: number): string {
  if (x < -8.5) return 'Z1-DECK-NORTH';
  if (x < -3.0) return 'Z2-DRAINAGE';
  if (x <= 3.0) return 'Z3-MIDSPAN';
  if (x <= 8.5) return 'Z6-PIER-SOUTH';
  return 'Z5-ABUTMENT-EAST';
}

function computeZoneHeatmapColor(
  zoneId: string,
  mode: HeatmapMode,
  readings: TelemetryReading[],
  readingsMap: Map<string, TelemetryReading>
): number {
  if (mode === 'health') {
    let sumH = 0;
    let countH = 0;
    for (let i = 0; i < readings.length; i++) {
      if (readings[i].zone_id === zoneId) {
        sumH += readings[i].health_score;
        countH++;
      }
    }
    const avgH = countH > 0 ? sumH / countH : 95;
    if (avgH < 70) return 0xef4444;
    if (avgH < 85) return 0xf59e0b;
    return 0x10b981;
  }

  if (mode === 'vibration') {
    const ax = Math.abs(readingsMap.get('SEN-04')?.calibrated_value ?? 0.2);
    const ay = Math.abs(readingsMap.get('SEN-05')?.calibrated_value ?? 0.2);
    const az = Math.abs(readingsMap.get('SEN-06')?.calibrated_value ?? 0.3);
    const vib = Math.max(ax, ay, az);
    const factor = zoneId === 'Z3-MIDSPAN' ? 1.0 : 0.65;
    const eff = vib * factor;
    if (eff >= 2.8) return 0xef4444;
    if (eff >= 1.4) return 0xf59e0b;
    return 0x10b981;
  }

  if (mode === 'load') {
    const tension = readingsMap.get('SEN-07')?.calibrated_value ?? 3100;
    const eff = zoneId === 'Z4-PYLON-WEST' || zoneId === 'Z3-MIDSPAN' ? tension : tension * 0.85;
    if (eff >= 4500) return 0xef4444;
    if (eff >= 3900) return 0xf59e0b;
    return 0x06b6d4;
  }

  if (mode === 'strain') {
    const disp = readingsMap.get('SEN-08')?.calibrated_value ?? 18;
    const tilt = Math.abs(readingsMap.get('SEN-09')?.calibrated_value ?? 0.15);
    if (disp >= 44 || tilt >= 1.2) return 0xef4444;
    if (disp >= 34 || tilt >= 0.7) return 0xf59e0b;
    return 0x10b981;
  }

  const temp = readingsMap.get('SEN-01')?.calibrated_value ?? 28;
  const wet = readingsMap.get('SEN-03')?.calibrated_value ?? 5;
  if (temp >= 45 || wet >= 75) return 0xef4444;
  if (temp >= 38 || wet >= 45) return 0xf59e0b;
  return 0x38bdf8;
}

function disposeObjectSubtree(root: THREE.Object3D) {
  root.traverse((obj: any) => {
    if (obj.geometry && typeof obj.geometry.dispose === 'function') {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m: THREE.Material) => m.dispose());
      } else if (typeof obj.material.dispose === 'function') {
        obj.material.dispose();
      }
    }
  });
}

export const BridgeDigitalTwin3D: React.FC<BridgeDigitalTwin3DProps> = ({
  bridge,
  sensors,
  readings,
  alerts = [],
  vehicleRouting = null,
  selectedSensorId,
  onSelectSensor,
  playbackSpeed,
  onChangePlaybackSpeed,
  darkMode,
  compact = false,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activePreset, setActivePreset] = useState<CameraPresetKey>('overview');
  const [exploded, setExploded] = useState(0);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [hoveredSensor, setHoveredSensor] = useState<{ id: string; label: string; val: string } | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const {
    weather,
    floodWaterEnabled,
    floodLevel,
    trafficDensity,
    hideVehicles,
    cameraProjection,
    heatmapMode,
    lightX,
    lightY,
    lightZ,
    lightIntensity,
    bridgeMaterialMode,
    scenarioDrawerOpen,
    playbackPaused,
    activeDockPanel,
    showTraffic,
    showRiver,
    showHeatmap,
    showLoadVectors,
    showSensors,
    showZones,
    showLabels,
    shadowsEnabled,
    highDetailVehicles,
    sensorPlacementMode,
    customAsset,
    placedSensors,
    setCameraProjection,
    setHeatmapMode,
    setBridgeMaterialMode,
    setScenarioDrawerOpen,
    setPlaybackPaused,
    setActiveDockPanel,
    setShowTraffic,
    setShowRiver,
    setShowHeatmap,
    setShowLoadVectors,
    setShowSensors,
    setShowZones,
    setShowLabels,
    setSensorPlacementMode,
    setSelectedComponentId,
    addPlacedSensor,
  } = useTwinStore();

  const readingsMap = useMemo(() => new Map(readings.map((r) => [r.sensor_id, r])), [readings]);
  const metrics = useMemo(() => deriveBridgeMetrics(readings), [readings]);
  const onlineSensorCount = useMemo(
    () =>
      sensors.filter((s) => {
        const r = readingsMap.get(s.sensor_id);
        return r && r.status !== 'STALE';
      }).length || sensors.length,
    [sensors, readingsMap]
  );

  const livePropsRef = useRef({
    sensors,
    readings,
    readingsMap,
    alerts,
    vehicleRouting,
    metrics,
    selectedSensorId,
    playbackSpeed,
    playbackPaused,
    exploded,
    darkMode,
    bridgeType: bridge.bridge_type,
    weather,
    floodWaterEnabled,
    floodLevel,
    trafficDensity,
    hideVehicles,
    cameraProjection,
    heatmapMode,
    lightX,
    lightY,
    lightZ,
    lightIntensity,
    bridgeMaterialMode,
    showTraffic,
    showRiver,
    showHeatmap,
    showLoadVectors,
    showSensors,
    showZones,
    showLabels,
    shadowsEnabled,
    highDetailVehicles,
    sensorPlacementMode,
    customAsset,
    placedSensors,
  });
  livePropsRef.current = {
    sensors,
    readings,
    readingsMap,
    alerts,
    vehicleRouting,
    metrics,
    selectedSensorId,
    playbackSpeed,
    playbackPaused,
    exploded,
    darkMode,
    bridgeType: bridge.bridge_type,
    weather,
    floodWaterEnabled,
    floodLevel,
    trafficDensity,
    hideVehicles,
    cameraProjection,
    heatmapMode,
    lightX,
    lightY,
    lightZ,
    lightIntensity,
    bridgeMaterialMode,
    showTraffic,
    showRiver,
    showHeatmap,
    showLoadVectors,
    showSensors,
    showZones,
    showLabels,
    shadowsEnabled,
    highDetailVehicles,
    sensorPlacementMode,
    customAsset,
    placedSensors,
  };

  const presetTriggerRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const onSelectRef = useRef(onSelectSensor);
  onSelectRef.current = onSelectSensor;
  const onSelectComponentRef = useRef(setSelectedComponentId);
  onSelectComponentRef.current = setSelectedComponentId;
  const onPlaceSensorRef = useRef(addPlacedSensor);
  onPlaceSensorRef.current = addPlacedSensor;

  const handleSelectPreset = (key: CameraPresetKey) => {
    setActivePreset(key);
    const p = CAMERA_PRESETS[key];
    presetTriggerRef.current = {
      pos: new THREE.Vector3(...p.pos),
      target: new THREE.Vector3(...p.target),
    };
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const hwCores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    const deviceMem = typeof navigator !== 'undefined' ? ((navigator as any).deviceMemory as number | undefined) ?? 8 : 8;
    const qualityTier: 'compact' | 'balanced' | 'high' =
      isSoftwareGl || viewportW < 640 || hwCores <= 4 || deviceMem <= 4
        ? 'compact'
        : viewportW >= 1200 && hwCores >= 8 && deviceMem >= 8
        ? 'high'
        : 'balanced';

    const maxDprForTier = isSoftwareGl
      ? 1
      : qualityTier === 'compact'
      ? Math.min(window.devicePixelRatio || 1, 1.35)
      : qualityTier === 'balanced'
      ? Math.min(window.devicePixelRatio || 1, 1.75)
      : Math.min(window.devicePixelRatio || 1, 2);

    let currentDpr = maxDprForTier;
    const shadowMapSize = qualityTier === 'high' ? 2048 : qualityTier === 'balanced' ? 1024 : 512;
    const waterSegX = qualityTier === 'compact' ? 36 : qualityTier === 'balanced' ? 52 : 68;
    const waterSegZ = qualityTier === 'compact' ? 18 : qualityTier === 'balanced' ? 24 : 32;
    const RAIN_COUNT = qualityTier === 'compact' ? 320 : qualityTier === 'balanced' ? 560 : 820;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: qualityTier === 'compact' ? 'default' : 'high-performance',
      });
    } catch {
      setWebglError('WebGL rendering is unavailable in this browser context.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(currentDpr);
    renderer.shadowMap.enabled = !isSoftwareGl && livePropsRef.current.shadowsEnabled;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 480;
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('3D graphics context paused; attempting restore.');
    };
    const handleContextRestored = () => setWebglError(null);
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    const bgHex = livePropsRef.current.darkMode ? 0x0b1120 : 0xe2e8f0;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.FogExp2(bgHex, 0.013);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTex = pmremGenerator.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    scene.environment = envTex;
    pmremGenerator.dispose();

    const perspCam = new THREE.PerspectiveCamera(46, width / height, 0.1, 220);
    perspCam.position.set(...CAMERA_PRESETS.overview.pos);

    const frustumBase = 24;
    const aspect = width / height;
    const orthoCam = new THREE.OrthographicCamera(
      (-frustumBase * aspect) / 2,
      (frustumBase * aspect) / 2,
      frustumBase / 2,
      -frustumBase / 2,
      -60,
      220
    );
    orthoCam.position.copy(perspCam.position);

    let activeProj = livePropsRef.current.cameraProjection;
    let activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
      activeProj === 'orthographic' ? orthoCam : perspCam;

    const controls = new OrbitControls(activeCamera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 6;
    controls.maxDistance = 58;
    controls.target.set(...CAMERA_PRESETS.overview.target);

    controls.addEventListener('start', () => {
      presetTriggerRef.current = null;
    });

    // 3-Point + Hemisphere Lighting Rig controlled smoothly via Scenario Control sliders
    const hemiLight = new THREE.HemisphereLight(0xcbe5ff, 0x1e293b, 0.8);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, livePropsRef.current.lightIntensity);
    keyLight.position.set(livePropsRef.current.lightX, livePropsRef.current.lightY, livePropsRef.current.lightZ);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 80;
    keyLight.shadow.camera.left = -22;
    keyLight.shadow.camera.right = 22;
    keyLight.shadow.camera.top = 18;
    keyLight.shadow.camera.bottom = -18;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rimLight.position.set(-18, 12, -20);
    scene.add(rimLight);

    // RiverSystem: Adaptive-resolution Normal-Computed Water Physics, Flow Texture, Wake Rings & Riverbanks
    const riverGroup = new THREE.Group();
    const waterGeo = new THREE.PlaneGeometry(160, 80, waterSegX, waterSegZ);
    waterGeo.rotateX(-Math.PI / 2);
    const waterBaseY = new Float32Array(waterGeo.attributes.position.count);
    for (let i = 0; i < waterBaseY.length; i++) {
      waterBaseY[i] = waterGeo.attributes.position.getY(i);
    }
    const maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const waterTex = createWaterSurfaceTexture(maxAniso);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x0f3b57,
      map: waterTex,
      roughness: 0.12,
      metalness: 0.82,
      transparent: true,
      opacity: 0.88,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = -3.4;
    waterMesh.receiveShadow = true;
    riverGroup.add(waterMesh);

    const foamGeo = new THREE.RingGeometry(1.5, 2.25, 28);
    const foamMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
    });
    const pierFoamRings: THREE.Mesh[] = [];
    for (const px of [-6.5, 6.5]) {
      for (let r = 0; r < 2; r++) {
        const foam = new THREE.Mesh(foamGeo, foamMat);
        foam.rotation.x = -Math.PI / 2;
        foam.position.set(px, -3.32, r * 0.45);
        riverGroup.add(foam);
        pierFoamRings.push(foam);
      }
    }
    scene.add(riverGroup);

    const bankGeo = new THREE.BoxGeometry(28, 4.4, 46);
    const bankMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.9,
      metalness: 0.04,
    });
    const leftBank = new THREE.Mesh(bankGeo, bankMat);
    leftBank.position.set(-25, -2.2, 0);
    leftBank.receiveShadow = true;
    const rightBank = new THREE.Mesh(bankGeo, bankMat);
    rightBank.position.set(25, -2.2, 0);
    rightBank.receiveShadow = true;
    scene.add(leftBank, rightBank);

    // Composite Bridge Root
    const bridgeRoot = new THREE.Group();
    scene.add(bridgeRoot);

    const proceduralGroup = new THREE.Group();
    const customModelGroup = new THREE.Group();
    bridgeRoot.add(proceduralGroup, customModelGroup);

    const deckGroup = new THREE.Group();
    const superGroup = new THREE.Group();
    const pierGroup = new THREE.Group();
    proceduralGroup.add(deckGroup, superGroup, pierGroup);

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.82,
      metalness: 0.08,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.34,
      metalness: 0.78,
    });
    const cableMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.24,
      metalness: 0.88,
    });
    const roadTex = createRoadTexture(renderer.capabilities.getMaxAnisotropy());
    const asphaltMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.85,
      metalness: 0.05,
    });

    const baseInspectableMeshes: THREE.Object3D[] = [];
    const customInspectableMeshes: THREE.Object3D[] = [];

    // Deck box girder + asphalt + guardrails + under-deck cross-ribs + expansion joints + streetlamps
    const girderGeo = new THREE.BoxGeometry(28, 0.9, 5.4);
    const girder = new THREE.Mesh(girderGeo, concreteMat);
    girder.position.y = 0.25;
    girder.castShadow = true;
    girder.receiveShadow = true;
    girder.userData.componentId = 'deck-girder';
    baseInspectableMeshes.push(girder);

    const roadSurfaceGeo = new THREE.BoxGeometry(28, 0.08, 4.6);
    const roadSurface = new THREE.Mesh(roadSurfaceGeo, asphaltMat);
    roadSurface.position.y = 0.74;
    roadSurface.receiveShadow = true;
    roadSurface.userData.componentId = 'deck-girder';
    baseInspectableMeshes.push(roadSurface);

    const railGeo = new THREE.BoxGeometry(28, 0.35, 0.12);
    const railNorth = new THREE.Mesh(railGeo, steelMat);
    railNorth.position.set(0, 0.92, 2.55);
    const railSouth = new THREE.Mesh(railGeo, steelMat);
    railSouth.position.set(0, 0.92, -2.55);
    deckGroup.add(girder, roadSurface, railNorth, railSouth);

    const ribGeo = new THREE.BoxGeometry(0.26, 0.38, 5.1);
    for (let rx = -12; rx <= 12; rx += 3) {
      const rib = new THREE.Mesh(ribGeo, steelMat);
      rib.position.set(rx, -0.35, 0);
      rib.userData.componentId = 'deck-girder';
      deckGroup.add(rib);
    }

    const expJointGeo = new THREE.BoxGeometry(0.22, 0.14, 4.64);
    const expJointMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.6 });
    const westExpJoint = new THREE.Mesh(expJointGeo, expJointMat);
    westExpJoint.position.set(-13.75, 0.78, 0);
    const eastExpJoint = new THREE.Mesh(expJointGeo, expJointMat);
    eastExpJoint.position.set(13.75, 0.78, 0);
    deckGroup.add(westExpJoint, eastExpJoint);

    const lampPostGeo = new THREE.CylinderGeometry(0.05, 0.06, 2.1, 8);
    const lampBulbGeo = new THREE.BoxGeometry(0.32, 0.08, 0.16);
    const lampBulbMat = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
    for (let lx = -11; lx <= 11; lx += 5.5) {
      for (const lz of [-2.5, 2.5]) {
        const post = new THREE.Mesh(lampPostGeo, steelMat);
        post.position.set(lx, 1.85, lz);
        const bulb = new THREE.Mesh(lampBulbGeo, lampBulbMat);
        bulb.position.set(lx, 2.9, lz - Math.sign(lz) * 0.14);
        deckGroup.add(post, bulb);
      }
    }

    // Oversized 3D Overhead LED Gantry Display & Approach Portal + Flashing Warning Beacons + Motorized Barriers
    const gantryGroup = new THREE.Group();
    const gantryCanvas = document.createElement('canvas');
    gantryCanvas.width = 1024;
    gantryCanvas.height = 320;
    const gantryTexture = new THREE.CanvasTexture(gantryCanvas);
    gantryTexture.colorSpace = THREE.SRGBColorSpace;
    gantryTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const gantryScreenMat = new THREE.MeshBasicMaterial({ map: gantryTexture });

    // Portal gantry spanning across roadway at x = -10.6 (faces oncoming & side viewers)
    const portalPostGeo = new THREE.BoxGeometry(0.28, 4.4, 0.28);
    const portalCrossGeo = new THREE.BoxGeometry(0.32, 0.28, 5.8);
    const portalBoardGeo = new THREE.BoxGeometry(0.26, 2.05, 6.2);
    const faceGeo = new THREE.PlaneGeometry(5.95, 1.86);
    for (const gx of [-10.6]) {
      const pL = new THREE.Mesh(portalPostGeo, steelMat);
      pL.position.set(gx, 2.9, 2.72);
      const pR = new THREE.Mesh(portalPostGeo, steelMat);
      pR.position.set(gx, 2.9, -2.72);
      const cross = new THREE.Mesh(portalCrossGeo, steelMat);
      cross.position.set(gx, 4.95, 0);
      const housing = new THREE.Mesh(portalBoardGeo, steelMat);
      housing.position.set(gx, 4.15, 0);

      const faceFront = new THREE.Mesh(faceGeo, gantryScreenMat);
      faceFront.position.set(gx + 0.14, 4.15, 0);
      faceFront.rotation.y = Math.PI / 2;

      const faceBack = new THREE.Mesh(faceGeo, gantryScreenMat);
      faceBack.position.set(gx - 0.14, 4.15, 0);
      faceBack.rotation.y = -Math.PI / 2;

      gantryGroup.add(pL, pR, cross, housing, faceFront, faceBack);
    }

    // Giant Central Double-Sided Incident & Routing LED Billboard above Deck Center (visible clearly in Overview & Elevation)
    const centralMastGeo = new THREE.CylinderGeometry(0.11, 0.14, 4.7, 10);
    const centralMastL = new THREE.Mesh(centralMastGeo, steelMat);
    centralMastL.position.set(-2.9, 3.05, 2.48);
    const centralMastR = new THREE.Mesh(centralMastGeo, steelMat);
    centralMastR.position.set(2.9, 3.05, 2.48);
    const centralHousingGeo = new THREE.BoxGeometry(8.4, 2.35, 0.34);
    const centralHousing = new THREE.Mesh(centralHousingGeo, steelMat);
    centralHousing.position.set(0, 5.45, 0);

    const centralFaceGeo = new THREE.PlaneGeometry(8.1, 2.18);
    const centralFaceFront = new THREE.Mesh(centralFaceGeo, gantryScreenMat);
    centralFaceFront.position.set(0, 5.45, 0.18);
    const centralFaceBack = new THREE.Mesh(centralFaceGeo, gantryScreenMat);
    centralFaceBack.position.set(0, 5.45, -0.18);
    centralFaceBack.rotation.y = Math.PI;

    const beaconLampGeo = new THREE.SphereGeometry(0.24, 14, 14);
    const gantryStrobeMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
    const strobeLeft = new THREE.Mesh(beaconLampGeo, gantryStrobeMat);
    strobeLeft.position.set(-3.95, 6.75, 0);
    const strobeRight = new THREE.Mesh(beaconLampGeo, gantryStrobeMat);
    strobeRight.position.set(3.95, 6.75, 0);

    const supportDropGeo = new THREE.CylinderGeometry(0.08, 0.08, 4.2, 8);
    const supportDropL = new THREE.Mesh(supportDropGeo, steelMat);
    supportDropL.position.set(-3.4, 2.8, -2.5);
    const supportDropR = new THREE.Mesh(supportDropGeo, steelMat);
    supportDropR.position.set(3.4, 2.8, -2.5);

    gantryGroup.add(
      centralMastL,
      centralMastR,
      supportDropL,
      supportDropR,
      centralHousing,
      centralFaceFront,
      centralFaceBack,
      strobeLeft,
      strobeRight
    );
    deckGroup.add(gantryGroup);

    // Motorized West & East Approach Boom Barriers
    const barrierPostGeo = new THREE.BoxGeometry(0.3, 1.05, 0.3);
    const barrierArmGeo = new THREE.BoxGeometry(0.1, 0.12, 4.7);
    barrierArmGeo.translate(0, 0, -2.35);
    const barrierArmMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.35, metalness: 0.3 });

    const westBarrierPost = new THREE.Mesh(barrierPostGeo, steelMat);
    westBarrierPost.position.set(-13.6, 1.25, 2.38);
    const westBarrierArm = new THREE.Mesh(barrierArmGeo, barrierArmMat);
    westBarrierArm.position.set(-13.6, 1.58, 2.38);
    westBarrierArm.rotation.x = Math.PI / 2 - 0.1;

    const eastBarrierPost = new THREE.Mesh(barrierPostGeo, steelMat);
    eastBarrierPost.position.set(13.6, 1.25, 2.38);
    const eastBarrierArm = new THREE.Mesh(barrierArmGeo, barrierArmMat);
    eastBarrierArm.position.set(13.6, 1.58, 2.38);
    eastBarrierArm.rotation.x = Math.PI / 2 - 0.1;
    deckGroup.add(westBarrierPost, westBarrierArm, eastBarrierPost, eastBarrierArm);

    let lastGantryRenderKey = '';

    // Substructure piers seated into riverbed + hydrodynamic cutwaters
    const capGeo = new THREE.BoxGeometry(2.4, 0.7, 6.2);
    const colGeo = new THREE.CylinderGeometry(0.65, 0.8, 3.6, 16);
    const footingGeo = new THREE.BoxGeometry(3.2, 0.8, 6.8);
    const cutwaterGeo = new THREE.ConeGeometry(0.75, 1.6, 4);
    const pierPositions = [-6.5, 6.5];
    for (const px of pierPositions) {
      const cap = new THREE.Mesh(capGeo, concreteMat);
      cap.position.set(px, -0.5, 0);
      cap.castShadow = true;
      cap.userData.componentId = 'substructure-piers';
      const colL = new THREE.Mesh(colGeo, concreteMat);
      colL.position.set(px, -2.3, 1.8);
      colL.castShadow = true;
      colL.userData.componentId = 'substructure-piers';
      const colR = new THREE.Mesh(colGeo, concreteMat);
      colR.position.set(px, -2.3, -1.8);
      colR.castShadow = true;
      colR.userData.componentId = 'substructure-piers';
      const footing = new THREE.Mesh(footingGeo, concreteMat);
      footing.position.set(px, -3.7, 0);
      footing.userData.componentId = 'substructure-piers';
      const cutwaterUp = new THREE.Mesh(cutwaterGeo, concreteMat);
      cutwaterUp.position.set(px, -2.6, -2.95);
      cutwaterUp.rotation.x = -Math.PI / 2;
      cutwaterUp.userData.componentId = 'substructure-piers';
      pierGroup.add(cap, colL, colR, footing, cutwaterUp);
      baseInspectableMeshes.push(cap, colL, colR, footing, cutwaterUp);
    }

    const buildSuperstructure = (type: BridgeModel['bridge_type']) => {
      while (superGroup.children.length > 0) {
        const child = superGroup.children.pop()!;
        if ((child as THREE.Mesh).geometry) {
          (child as THREE.Mesh).geometry.dispose();
        }
        superGroup.remove(child);
      }

      if (type === 'Arch-Truss') {
        const archCurve = new THREE.QuadraticBezierCurve3(
          new THREE.Vector3(-12, 0.8, 0),
          new THREE.Vector3(0, 10.6, 0),
          new THREE.Vector3(12, 0.8, 0)
        );
        for (const zOff of [-2.4, 2.4]) {
          const archGeo = new THREE.TubeGeometry(archCurve, 36, 0.28, 10, false);
          const arch = new THREE.Mesh(archGeo, steelMat);
          arch.position.z = zOff;
          arch.castShadow = true;
          arch.userData.componentId = 'superstructure-pylons';
          superGroup.add(arch);

          for (let x = -9; x <= 9; x += 2.25) {
            const t = (x + 12) / 24;
            const pt = archCurve.getPoint(t);
            const h = Math.max(0.4, pt.y - 0.75);
            const hanger = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, h, 8), cableMat);
            hanger.position.set(x, 0.75 + h / 2, zOff);
            hanger.userData.componentId = 'superstructure-pylons';
            superGroup.add(hanger);

            if (x < 8) {
              const tNext = (x + 2.25 + 12) / 24;
              const ptNext = archCurve.getPoint(tNext);
              const start = new THREE.Vector3(x, pt.y, zOff);
              const end = new THREE.Vector3(x + 2.25, 0.8, zOff);
              const diagLen = start.distanceTo(end);
              const diag = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, diagLen, 6), steelMat);
              diag.position.copy(start).lerp(end, 0.5);
              diag.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
              diag.userData.componentId = 'superstructure-pylons';
              superGroup.add(diag);

              if (ptNext.y > 4.2 && zOff === -2.4) {
                const brace = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 4.8), steelMat);
                brace.position.set(x + 2.25, ptNext.y - 0.1, 0);
                superGroup.add(brace);
              }
            }
          }
        }
        return;
      }

      const towerHeight = type === 'Suspension' ? 8.2 : 9.4;
      for (const px of pierPositions) {
        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.75, towerHeight, 0.75), steelMat);
        legL.position.set(px, towerHeight / 2 + 0.3, 2.4);
        legL.castShadow = true;
        legL.userData.componentId = 'superstructure-pylons';
        const legR = new THREE.Mesh(new THREE.BoxGeometry(0.75, towerHeight, 0.75), steelMat);
        legR.position.set(px, towerHeight / 2 + 0.3, -2.4);
        legR.castShadow = true;
        legR.userData.componentId = 'superstructure-pylons';
        const crossTop = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.75, 5.6), steelMat);
        crossTop.position.set(px, towerHeight - 0.3, 0);
        const crossMid = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 5.2), steelMat);
        crossMid.position.set(px, towerHeight * 0.52, 0);
        superGroup.add(legL, legR, crossTop, crossMid);
      }

      if (type === 'Cable-Stayed') {
        const anchors = [-12.2, -10.2, -8.5, -4.5, -2.8, -1.0, 1.0, 2.8, 4.5, 8.5, 10.2, 12.2];
        for (const ax of anchors) {
          const px = ax < 0 ? -6.5 : 6.5;
          for (const zOff of [-2.4, 2.4]) {
            const start = new THREE.Vector3(px, towerHeight - 0.6, zOff);
            const end = new THREE.Vector3(ax, 0.85, zOff);
            const len = start.distanceTo(end);
            const stay = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, len, 6), cableMat);
            stay.position.copy(start).lerp(end, 0.5);
            stay.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
            stay.userData.componentId = 'superstructure-pylons';
            superGroup.add(stay);
          }
        }
      } else {
        const catCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-13.5, 1.1, 0),
          new THREE.Vector3(-6.5, towerHeight - 0.1, 0),
          new THREE.Vector3(0, 2.2, 0),
          new THREE.Vector3(6.5, towerHeight - 0.1, 0),
          new THREE.Vector3(13.5, 1.1, 0),
        ]);
        for (const zOff of [-2.4, 2.4]) {
          const mainCable = new THREE.Mesh(new THREE.TubeGeometry(catCurve, 40, 0.13, 8, false), cableMat);
          mainCable.position.z = zOff;
          superGroup.add(mainCable);
          for (let x = -11; x <= 11; x += 1.8) {
            if (Math.abs(Math.abs(x) - 6.5) < 0.7) continue;
            const u = (x + 13.5) / 27;
            const pt = catCurve.getPoint(Math.min(0.99, Math.max(0.01, u)));
            const h = Math.max(0.3, pt.y - 0.8);
            const susp = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, h, 6), cableMat);
            susp.position.set(x, 0.8 + h / 2, zOff);
            superGroup.add(susp);
          }
        }
      }
    };

    let currentBridgeType = livePropsRef.current.bridgeType;
    buildSuperstructure(currentBridgeType);

    // Custom Asset Loader (GLTF/GLB & OBJ)
    let loadedAssetId: string | null = null;
    const gltfLoader = new GLTFLoader();
    const objLoader = new OBJLoader();

    const syncCustomAsset = (asset: typeof livePropsRef.current.customAsset) => {
      customInspectableMeshes.length = 0;
      while (customModelGroup.children.length > 0) {
        const c = customModelGroup.children.pop()!;
        disposeObjectSubtree(c);
        customModelGroup.remove(c);
      }
      if (!asset) {
        proceduralGroup.visible = true;
        return;
      }
      proceduralGroup.visible = false;

      const normalizeAndAttach = (root: THREE.Object3D) => {
        root.traverse((child: any) => {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            child.userData.componentId = 'deck-girder';
            customInspectableMeshes.push(child);
            if (!child.material) {
              child.material = steelMat;
            }
          }
        });
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxAxis = Math.max(size.x, size.y, size.z, 0.01);
        const scale = 27.0 / maxAxis;
        root.scale.setScalar(scale);
        root.position.set(-center.x * scale, -center.y * scale + 1.2, -center.z * scale);
        customModelGroup.add(root);
      };

      if (asset.format === 'obj') {
        objLoader.load(asset.objectUrl, normalizeAndAttach, undefined, () => {
          proceduralGroup.visible = true;
        });
      } else {
        gltfLoader.load(
          asset.objectUrl,
          (gltf) => normalizeAndAttach(gltf.scene),
          undefined,
          () => {
            proceduralGroup.visible = true;
          }
        );
      }
    };

    if (livePropsRef.current.customAsset) {
      loadedAssetId = livePropsRef.current.customAsset.id;
      syncCustomAsset(livePropsRef.current.customAsset);
    }

    // Zone Boundary Wireframes
    const zonesGroup = new THREE.Group();
    const zoneWireMeshes: Array<{ zoneId: string; mat: THREE.LineBasicMaterial; geo: THREE.EdgesGeometry }> = [];
    for (const zb of ZONE_BOUNDS) {
      const boxGeo = new THREE.BoxGeometry(zb.width - 0.15, zb.height, 6.2);
      const edges = new THREE.EdgesGeometry(boxGeo);
      const lMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.42,
      });
      const wire = new THREE.LineSegments(edges, lMat);
      const yOffset = zb.zoneId === 'Z4-PYLON-WEST' ? 4.4 : zb.zoneId === 'Z6-PIER-SOUTH' ? -1.4 : 1.05;
      wire.position.set(zb.xCenter, yOffset, 0);
      zonesGroup.add(wire);
      zoneWireMeshes.push({ zoneId: zb.zoneId, mat: lMat, geo: edges });
      boxGeo.dispose();
    }
    zonesGroup.visible = livePropsRef.current.showZones;
    bridgeRoot.add(zonesGroup);

    // HealthHeatmap ribbons above deck
    const heatmapGroup = new THREE.Group();
    const zoneHeatMeshes: Array<{ zoneId: string; mat: THREE.MeshBasicMaterial; geo: THREE.BoxGeometry }> = [];
    for (const zb of ZONE_BOUNDS) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x10b981,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
      });
      const geo = new THREE.BoxGeometry(zb.width, 0.14, 4.9);
      const ribbon = new THREE.Mesh(geo, mat);
      ribbon.position.set(zb.xCenter, 0.88, 0);
      heatmapGroup.add(ribbon);
      zoneHeatMeshes.push({ zoneId: zb.zoneId, mat, geo });
    }
    heatmapGroup.visible = livePropsRef.current.showHeatmap;
    bridgeRoot.add(heatmapGroup);

    // LoadVisualization (shared CylinderGeometry)
    const loadGroup = new THREE.Group();
    const loadBarGeo = new THREE.CylinderGeometry(0.12, 0.12, 1.0, 8);
    const loadBars: Array<{ mesh: THREE.Mesh; x: number }> = [];
    const loadMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
    });
    for (let x = -10; x <= 10; x += 2.5) {
      const bar = new THREE.Mesh(loadBarGeo, loadMat);
      bar.position.set(x, 1.35, 0);
      loadGroup.add(bar);
      loadBars.push({ mesh: bar, x });
    }
    loadGroup.visible = livePropsRef.current.showLoadVectors;
    bridgeRoot.add(loadGroup);

    // Composite Multi-Type Traffic Fleet
    const trafficFleet = createCompositeTrafficFleet();
    bridgeRoot.add(trafficFleet.group);

    // WeatherSystem adaptive rain particles
    const rainPositions = new Float32Array(RAIN_COUNT * 3);
    for (let i = 0; i < RAIN_COUNT; i++) {
      rainPositions[i * 3] = (Math.random() - 0.5) * 44;
      rainPositions[i * 3 + 1] = Math.random() * 18;
      rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 28;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.PointsMaterial({
      color: 0x93c5fd,
      size: 0.16,
      transparent: true,
      opacity: 0.68,
    });
    const rainPoints = new THREE.Points(rainGeo, rainMat);
    rainPoints.visible = false;
    scene.add(rainPoints);

    // Sensor Beacons (shared geometry) + Custom Placed Sensor Markers
    const sensorGroup = new THREE.Group();
    bridgeRoot.add(sensorGroup);
    const beaconGeo = new THREE.SphereGeometry(0.36, 18, 18);
    const ringGeo = new THREE.RingGeometry(0.45, 0.64, 24);
    const placedPinGeo = new THREE.OctahedronGeometry(0.28, 0);
    const placedPinMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x083344 });

    let sensorMeshes: Record<
      string,
      { mesh: THREE.Mesh; ring: THREE.Mesh; mat: THREE.MeshStandardMaterial; ringMat: THREE.MeshBasicMaterial }
    > = {};
    let clickableProxies: THREE.Object3D[] = [];
    const customPlacedGroup = new THREE.Group();
    sensorGroup.add(customPlacedGroup);
    let renderedPlacedCount = 0;
    let syncedSensorsKey = '';

    const syncSensorBeacons = (sensorList: SensorDefinition[]) => {
      const nextKey = sensorList.map((s) => `${s.sensor_id}:${s.position_3d.join(',')}`).join('|');
      if (nextKey === syncedSensorsKey) return;
      syncedSensorsKey = nextKey;

      Object.values(sensorMeshes).forEach((sm) => {
        sensorGroup.remove(sm.mesh);
        sensorGroup.remove(sm.ring);
        sm.mat.dispose();
        sm.ringMat.dispose();
      });
      sensorMeshes = {};
      clickableProxies = [];

      for (const s of sensorList) {
        const mat = new THREE.MeshStandardMaterial({
          color: 0x16a34a,
          emissive: 0x052e16,
          roughness: 0.25,
          metalness: 0.3,
        });
        const beacon = new THREE.Mesh(beaconGeo, mat);
        beacon.position.set(...s.position_3d);
        beacon.layers.enable(1);
        beacon.userData.sensorId = s.sensor_id;

        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x06b6d4,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.55,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(s.position_3d[0], s.position_3d[1] - 0.18, s.position_3d[2]);
        ring.visible = false;

        sensorGroup.add(beacon, ring);
        clickableProxies.push(beacon);
        sensorMeshes[s.sensor_id] = { mesh: beacon, ring, mat, ringMat };
      }
    };

    syncSensorBeacons(livePropsRef.current.sensors);

    if (!isSoftwareGl) {
      renderer.compile(scene, activeCamera);
    }

    // Raycasting with 6px click-vs-drag threshold so OrbitControls dragging never triggers accidental clicks
    const sensorRaycaster = new THREE.Raycaster();
    sensorRaycaster.layers.set(1);
    const bridgeRaycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let lastMoveTs = 0;
    let pointerDownPos: { x: number; y: number } | null = null;
    let lastHoveredId: string | null = null;

    const updatePointer = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerMove = (ev: PointerEvent) => {
      const now = performance.now();
      if (now - lastMoveTs < 50) return;
      lastMoveTs = now;
      updatePointer(ev);
      if (livePropsRef.current.showSensors) {
        sensorRaycaster.setFromCamera(pointer, activeCamera);
        const hits = sensorRaycaster.intersectObjects(clickableProxies, false);
        if (hits.length > 0) {
          const sid = hits[0].object.userData.sensorId as string;
          const def = livePropsRef.current.sensors.find((s) => s.sensor_id === sid);
          const r = livePropsRef.current.readingsMap.get(sid);
          renderer.domElement.style.cursor = 'pointer';
          lastHoveredId = sid;
          setHoveredSensor({
            id: def ? `${getSensorAlias(def)} (${sid})` : sid,
            label: def?.label || sid,
            val: r ? `${r.calibrated_value} ${r.unit} (${r.status})` : 'Streaming live...',
          });
          return;
        }
      }
      renderer.domElement.style.cursor = livePropsRef.current.sensorPlacementMode ? 'crosshair' : 'grab';
      if (lastHoveredId !== null) {
        lastHoveredId = null;
        setHoveredSensor(null);
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!pointerDownPos) return;
      const dragDist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (dragDist >= 6) return;

      updatePointer(ev);
      const activeBridgeMeshes = proceduralGroup.visible ? baseInspectableMeshes : customInspectableMeshes;
      if (livePropsRef.current.sensorPlacementMode) {
        bridgeRaycaster.setFromCamera(pointer, activeCamera);
        const bHits = bridgeRaycaster.intersectObjects(activeBridgeMeshes, true);
        if (bHits.length > 0) {
          const p = bHits[0].point;
          const zoneId = getZoneFromX(p.x);
          onPlaceSensorRef.current({
            id: `AUX-${Date.now().toString().slice(-4)}`,
            label: `Placed Probe (${zoneId})`,
            zone_id: zoneId,
            position: [Number(p.x.toFixed(2)), Number((p.y + 0.25).toFixed(2)), Number(p.z.toFixed(2))],
          });
        }
        return;
      }

      if (livePropsRef.current.showSensors) {
        sensorRaycaster.setFromCamera(pointer, activeCamera);
        const sHits = sensorRaycaster.intersectObjects(clickableProxies, false);
        if (sHits.length > 0) {
          const sid = sHits[0].object.userData.sensorId as string;
          onSelectRef.current(sid);
          return;
        }
      }

      bridgeRaycaster.setFromCamera(pointer, activeCamera);
      const cHits = bridgeRaycaster.intersectObjects(activeBridgeMeshes, true);
      if (cHits.length > 0 && cHits[0].object.userData.componentId) {
        onSelectComponentRef.current(String(cHits[0].object.userData.componentId));
      }
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    let lastSizeW = width;
    let lastSizeH = height;
    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 480;
      if (w === lastSizeW && h === lastSizeH) return;
      lastSizeW = w;
      lastSizeH = h;
      const asp = w / h;
      perspCam.aspect = asp;
      perspCam.updateProjectionMatrix();

      const dist = activeCamera.position.distanceTo(controls.target);
      const f = Math.max(12, dist * 0.72);
      orthoCam.left = (-f * asp) / 2;
      orthoCam.right = (f * asp) / 2;
      orthoCam.top = f / 2;
      orthoCam.bottom = -f / 2;
      orthoCam.updateProjectionMatrix();

      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    resizeObserver?.observe(container);

    let frameId = 0;
    let disposed = false;
    let isContainerVisible = true;
    let isLoopScheduled = false;
    let simTime = 0;
    const clock = new THREE.Clock();
    let lastTelemetryVisualKey = '';
    let avgFrameMs = 16.6;
    let slowFrameStreak = 0;
    let lastTickTs = performance.now();

    const scheduleNextFrame = () => {
      if (disposed || isLoopScheduled) return;
      if (!isContainerVisible || document.hidden) return;
      isLoopScheduled = true;
      if (isSoftwareGl) {
        afterDraw(() => {
          isLoopScheduled = false;
          tick();
        });
      } else {
        frameId = requestAnimationFrame(() => {
          isLoopScheduled = false;
          tick();
        });
      }
    };

    const wakeRenderLoop = () => {
      if (disposed) return;
      if (isContainerVisible && !document.hidden && !isLoopScheduled) {
        clock.getDelta();
        lastTickTs = performance.now();
        tick();
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden) wakeRenderLoop();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const visible = entries.some((e) => e.isIntersecting);
              isContainerVisible = visible;
              if (visible) wakeRenderLoop();
            },
            { threshold: 0.05 }
          )
        : null;
    intersectionObserver?.observe(container);

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext | null;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      if (!isContainerVisible || document.hidden) return;

      const nowTs = performance.now();
      const frameElapsedMs = nowTs - lastTickTs;
      lastTickTs = nowTs;
      if (!isSoftwareGl && frameElapsedMs < 250) {
        avgFrameMs = avgFrameMs * 0.9 + frameElapsedMs * 0.1;
        if (avgFrameMs > 38 && currentDpr > 1) {
          slowFrameStreak++;
          if (slowFrameStreak >= 24) {
            currentDpr = Math.max(1, Number((currentDpr - 0.25).toFixed(2)));
            renderer.setPixelRatio(currentDpr);
            slowFrameStreak = 0;
          }
        } else {
          slowFrameStreak = Math.max(0, slowFrameStreak - 1);
        }
      }

      const rawDelta = Math.min(0.1, clock.getDelta());
      const props = livePropsRef.current;
      const delta = props.playbackPaused ? 0 : rawDelta;
      simTime += delta;

      renderer.shadowMap.enabled = !isSoftwareGl && props.shadowsEnabled;

      // Damped Directional Lighting from Scenario Control sliders (zero React churn)
      keyLight.position.x = THREE.MathUtils.damp(keyLight.position.x, props.lightX, 8, rawDelta);
      keyLight.position.y = THREE.MathUtils.damp(keyLight.position.y, props.lightY, 8, rawDelta);
      keyLight.position.z = THREE.MathUtils.damp(keyLight.position.z, props.lightZ, 8, rawDelta);
      keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, props.lightIntensity, 8, rawDelta);

      // Material Mode Preview (PBR steel, Stress tint, Concrete matte, Wireframe CAD)
      const isWire = props.bridgeMaterialMode === 'wireframe-cad';
      concreteMat.wireframe = isWire;
      steelMat.wireframe = isWire;
      if (props.bridgeMaterialMode === 'stress-tint') {
        const azStress = Math.abs(props.readingsMap.get('SEN-06')?.calibrated_value ?? 0.3);
        const tensionStress = props.readingsMap.get('SEN-07')?.calibrated_value ?? 3100;
        const stressFactor = Math.min(1, Math.max(0, (azStress / 4.5 + (tensionStress - 2400) / 2600) * 0.55));
        _stressColor.setHex(0x64748b).lerp(_stressSteelTarget, stressFactor);
        steelMat.color.copy(_stressColor);
        steelMat.roughness = 0.42;
        steelMat.metalness = 0.55;
        concreteMat.color.setHex(0x94a3b8).lerp(_stressConcreteTarget, stressFactor * 0.65);
      } else if (props.bridgeMaterialMode === 'concrete-matte') {
        steelMat.color.setHex(0x64748b);
        steelMat.roughness = 0.85;
        steelMat.metalness = 0.08;
        concreteMat.color.setHex(0xcbd5e1);
      } else {
        steelMat.color.setHex(0x334155);
        steelMat.roughness = 0.34;
        steelMat.metalness = 0.78;
        concreteMat.color.setHex(0x94a3b8);
      }

      // Projection switching (Perspective <-> Orthographic) preserving viewpoint
      if (props.cameraProjection !== activeProj) {
        const prevCam = activeCamera;
        activeProj = props.cameraProjection;
        if (activeProj === 'orthographic') {
          orthoCam.position.copy(prevCam.position);
          const w = container?.clientWidth || 800;
          const h = container?.clientHeight || 480;
          const asp = w / h;
          const dist = Math.max(10, prevCam.position.distanceTo(controls.target));
          const f = dist * 0.72;
          orthoCam.left = (-f * asp) / 2;
          orthoCam.right = (f * asp) / 2;
          orthoCam.top = f / 2;
          orthoCam.bottom = -f / 2;
          orthoCam.zoom = 1;
          orthoCam.updateProjectionMatrix();
          activeCamera = orthoCam;
        } else {
          perspCam.position.copy(prevCam.position);
          perspCam.updateProjectionMatrix();
          activeCamera = perspCam;
        }
        controls.object = activeCamera;
        controls.update();
      }

      // Custom GLB/GLTF/OBJ asset swap check
      const nextAssetId = props.customAsset?.id ?? null;
      if (nextAssetId !== loadedAssetId) {
        loadedAssetId = nextAssetId;
        syncCustomAsset(props.customAsset);
      }

      // Sync custom placed sensor pins
      if (props.placedSensors.length !== renderedPlacedCount) {
        while (customPlacedGroup.children.length > 0) {
          customPlacedGroup.remove(customPlacedGroup.children.pop()!);
        }
        for (const ps of props.placedSensors) {
          const pin = new THREE.Mesh(placedPinGeo, placedPinMat);
          pin.position.set(...ps.position);
          customPlacedGroup.add(pin);
        }
        renderedPlacedCount = props.placedSensors.length;
      }

      // Theme & weather sky/fog sync
      const targetBg = props.darkMode
        ? props.weather === 'CYCLONE' || props.weather === 'HEAVY_RAIN'
          ? 0x070c18
          : 0x0b1120
        : props.weather === 'FOG'
        ? 0xcbd5e1
        : 0xe2e8f0;
      const fogDensity =
        props.weather === 'FOG'
          ? 0.036
          : props.weather === 'CYCLONE'
          ? 0.025
          : props.weather === 'HEAVY_RAIN'
          ? 0.02
          : 0.012;

      if ((scene.background as THREE.Color).getHex() !== targetBg) {
        (scene.background as THREE.Color).setHex(targetBg);
        (scene.fog as THREE.FogExp2).color.setHex(targetBg);
      }
      (scene.fog as THREE.FogExp2).density = fogDensity;

      // Bridge type change
      if (props.bridgeType !== currentBridgeType) {
        currentBridgeType = props.bridgeType;
        buildSuperstructure(currentBridgeType);
      }

      // Exploded inspection
      const exp = props.exploded;
      superGroup.position.y = THREE.MathUtils.damp(superGroup.position.y, exp * 2.6, 6, rawDelta);
      pierGroup.position.y = THREE.MathUtils.damp(pierGroup.position.y, -exp * 2.2, 6, rawDelta);

      // RiverSystem height, flood tint, current texture flow, multi-octave waves & pier wake rings
      riverGroup.visible = props.showRiver;
      if (props.showRiver) {
        const effFlood = props.floodWaterEnabled ? Math.max(45, props.floodLevel) : Math.min(22, props.floodLevel);
        const floodRatio = effFlood / 100;
        const floodRise = floodRatio * 2.25;
        const nextY = THREE.MathUtils.damp(waterMesh.position.y, -3.55 + floodRise, 4, rawDelta);
        waterMesh.position.y = nextY;

        waterMat.color.setHex(props.floodWaterEnabled || floodRatio > 0.55 ? 0x164e63 : 0x0f3b57);
        waterMat.opacity = Math.min(0.95, 0.84 + floodRatio * 0.11);

        if (delta > 0) {
          const flowSpeed =
            (props.weather === 'CYCLONE' ? 0.52 : props.weather === 'HEAVY_RAIN' ? 0.34 : 0.14) *
            (1 + floodRatio * 0.8);
          waterTex.offset.y -= delta * flowSpeed;

          const posAttr = waterGeo.attributes.position;
          const amp =
            (props.weather === 'CYCLONE' ? 0.3 : props.weather === 'HEAVY_RAIN' ? 0.2 : 0.08) + floodRatio * 0.1;
          for (let i = 0; i < posAttr.count; i++) {
            const x = posAttr.getX(i);
            const z = posAttr.getZ(i);
            const primarySwell = Math.sin(x * 0.16 + simTime * 2.1) * amp;
            const crossChop = Math.cos(z * 0.26 - simTime * 1.85) * (amp * 0.65);
            const windRipple = Math.sin((x + z) * 0.42 + simTime * 3.1) * (amp * 0.28);
            const distPierL = Math.hypot(x + 6.5, z);
            const distPierR = Math.hypot(x - 6.5, z);
            const wake =
              (Math.sin(distPierL * 2.1 - simTime * 4.2) / (1 + distPierL * 0.45) +
                Math.sin(distPierR * 2.1 - simTime * 4.2) / (1 + distPierR * 0.45)) *
              (amp * 0.45);
            posAttr.setY(i, waterBaseY[i] + primarySwell + crossChop + windRipple + wake);
          }
          posAttr.needsUpdate = true;
          if (!isSoftwareGl && qualityTier !== 'compact' && Math.floor(simTime * 16) % 2 === 0) {
            waterGeo.computeVertexNormals();
          }

          for (let f = 0; f < pierFoamRings.length; f++) {
            const ring = pierFoamRings[f];
            ring.position.y = nextY + 0.09;
            const pulse = 1 + ((simTime * 0.85 + f * 0.4) % 1) * (0.45 + floodRatio * 0.55);
            ring.scale.set(pulse, pulse, 1);
          }
        }
      }

      // WeatherSystem rain particles
      const showRain = props.weather === 'RAIN' || props.weather === 'HEAVY_RAIN' || props.weather === 'CYCLONE';
      rainPoints.visible = showRain;
      if (showRain && delta > 0) {
        const fallSpeed = props.weather === 'CYCLONE' ? 24 : props.weather === 'HEAVY_RAIN' ? 18 : 12;
        const windDrift = props.weather === 'CYCLONE' ? 7.5 : props.weather === 'HEAVY_RAIN' ? 2.2 : 0.6;
        const posArr = rainGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < RAIN_COUNT; i++) {
          posArr[i * 3 + 1] -= fallSpeed * delta * props.playbackSpeed;
          posArr[i * 3] += windDrift * delta * props.playbackSpeed;
          if (posArr[i * 3 + 1] < -4) {
            posArr[i * 3 + 1] = 16;
            posArr[i * 3] = (Math.random() - 0.5) * 44;
          }
        }
        rainGeo.attributes.position.needsUpdate = true;
      }

      // Structural vibration, tilt, and expansion joint response driven by AX / AY / AZ / SEN-08 / SEN-09 telemetry
      const ax = Math.abs(props.readingsMap.get('SEN-04')?.calibrated_value ?? 0.1);
      const az = Math.abs(props.readingsMap.get('SEN-06')?.calibrated_value ?? 0.2);
      const dispMm = props.readingsMap.get('SEN-08')?.calibrated_value ?? 18;
      const tiltDeg = props.readingsMap.get('SEN-09')?.calibrated_value ?? 0.12;
      const speed = props.playbackPaused ? 0 : props.playbackSpeed;
      const vibAmp = Math.min(0.22, (ax + az) * 0.025);
      deckGroup.position.y = Math.sin(simTime * 6.0) * vibAmp;
      deckGroup.position.x = Math.cos(simTime * 4.5) * (vibAmp * 0.45);
      pierGroup.rotation.z = THREE.MathUtils.damp(pierGroup.rotation.z, THREE.MathUtils.degToRad(tiltDeg * 0.45), 5, rawDelta);
      const jointShift = Math.min(0.35, Math.max(0, (dispMm - 18) * 0.006));
      westExpJoint.position.x = -13.75 - jointShift;
      eastExpJoint.position.x = 13.75 + jointShift;

      // Oversized 3D LED Gantry Display & Flashing Beacons + Motorized Approach Boom Barriers
      const routing = props.vehicleRouting;
      const routingMode = routing?.mode ?? 'ALL_ALLOWED';
      const speedLimitKmh = routing?.speed_limit_kmh ?? 60;
      const activeTopAlert = props.alerts.find((a) => a.status !== 'ACKNOWLEDGED' && a.severity === 'CRITICAL')
        || props.alerts.find((a) => a.status !== 'ACKNOWLEDGED');
      const nextGantryKey = `${routingMode}|${speedLimitKmh}|${routing?.gantry_headline || ''}|${routing?.reason || ''}|${activeTopAlert?.alert_id || ''}|${props.metrics.vibrationG}|${props.metrics.displacementMm}`;
      if (nextGantryKey !== lastGantryRenderKey) {
        lastGantryRenderKey = nextGantryKey;
        drawGantrySignCanvas(gantryCanvas, routing, activeTopAlert, props.metrics);
        gantryTexture.needsUpdate = true;
      }

      const strobeFlash = Math.floor(simTime * 4.5) % 2 === 0;
      if (routingMode === 'NO_VEHICLES_CLOSED') {
        gantryStrobeMat.color.setHex(strobeFlash ? 0xef4444 : 0x7f1d1d);
      } else if (routingMode === 'EMERGENCY_ONLY') {
        gantryStrobeMat.color.setHex(strobeFlash ? 0xf97316 : 0xef4444);
      } else if (routingMode === 'LIGHT_ONLY') {
        gantryStrobeMat.color.setHex(strobeFlash ? 0xf59e0b : 0x78350f);
      } else {
        gantryStrobeMat.color.setHex(0x10b981);
      }

      const targetBarrierAngle =
        routingMode === 'NO_VEHICLES_CLOSED'
          ? 0
          : routingMode === 'EMERGENCY_ONLY'
          ? 0.38
          : routingMode === 'LIGHT_ONLY'
          ? 1.05
          : Math.PI / 2 - 0.08;
      westBarrierArm.rotation.x = THREE.MathUtils.damp(westBarrierArm.rotation.x, targetBarrierAngle, 6, rawDelta);
      eastBarrierArm.rotation.x = THREE.MathUtils.damp(eastBarrierArm.rotation.x, targetBarrierAngle, 6, rawDelta);

      // Composite Multi-Type Traffic Fleet update obeying live Vehicle Routing Mode
      const vehiclesVisible = props.showTraffic && !props.hideVehicles;
      trafficFleet.group.visible = vehiclesVisible;
      if (vehiclesVisible) {
        trafficFleet.update(
          delta,
          speed,
          props.trafficDensity,
          deckGroup.position.y,
          props.highDetailVehicles,
          routingMode,
          speedLimitKmh,
          simTime
        );
      }

      // Sync sensor beacons dynamically when registry changes
      syncSensorBeacons(props.sensors);

      const telemetryStamp = props.readings[0]?.timestamp || 'init';
      const nextVisualKey = `${telemetryStamp}|${props.heatmapMode}|${props.showZones}|${props.showHeatmap}|${props.bridgeMaterialMode}|${props.selectedSensorId || ''}`;
      const visualColorsDirty = nextVisualKey !== lastTelemetryVisualKey;
      if (visualColorsDirty) {
        lastTelemetryVisualKey = nextVisualKey;
      }

      // Zone Boundary Wireframes update (dirty-checked)
      zonesGroup.visible = props.showZones;
      if (props.showZones && visualColorsDirty) {
        for (const zw of zoneWireMeshes) {
          zw.mat.color.setHex(computeZoneHeatmapColor(zw.zoneId, 'health', props.readings, props.readingsMap));
        }
      }

      // Multi-mode HealthHeatmap update (dirty-checked)
      const heatVisible = props.showHeatmap || props.bridgeMaterialMode === 'stress-tint';
      heatmapGroup.visible = heatVisible;
      if (heatVisible && visualColorsDirty) {
        for (const zh of zoneHeatMeshes) {
          zh.mat.color.setHex(computeZoneHeatmapColor(zh.zoneId, props.heatmapMode, props.readings, props.readingsMap));
        }
      }

      // LoadVisualization update
      loadGroup.visible = props.showLoadVectors;
      if (props.showLoadVectors) {
        const tension = props.readingsMap.get('SEN-07')?.calibrated_value ?? 3100;
        const baseScale = Math.max(0.5, Math.min(3.5, tension / 1600));
        for (const lb of loadBars) {
          const spanProfile = 1 - Math.abs(lb.x) / 14;
          const h = baseScale * (0.6 + spanProfile * 1.1) + Math.sin(simTime * 3 + lb.x) * 0.12;
          lb.mesh.scale.set(1, h, 1);
          lb.mesh.position.y = 0.8 + h * 0.5;
        }
      }

      // Sensor beacons
      sensorGroup.visible = props.showSensors;
      if (props.showSensors) {
        for (const s of props.sensors) {
          const entry = sensorMeshes[s.sensor_id];
          if (!entry) continue;
          const isSelected = props.selectedSensorId === s.sensor_id;

          if (visualColorsDirty) {
            const r = props.readingsMap.get(s.sensor_id);
            if (r?.status === 'CRITICAL') {
              entry.mat.color.setHex(0xef4444);
              entry.mat.emissive.setHex(0x7f1d1d);
            } else if (r?.status === 'WARNING' || r?.status === 'STALE') {
              entry.mat.color.setHex(0xf59e0b);
              entry.mat.emissive.setHex(0x78350f);
            } else {
              entry.mat.color.setHex(0x10b981);
              entry.mat.emissive.setHex(0x064e3b);
            }
          }

          const scaleTarget = isSelected ? 1.45 : 1.0;
          entry.mesh.scale.setScalar(THREE.MathUtils.damp(entry.mesh.scale.x, scaleTarget, 8, rawDelta));
          entry.ring.visible = isSelected;
        }
      }

      // Smooth camera preset transition
      if (presetTriggerRef.current) {
        _targetPos.copy(presetTriggerRef.current.pos);
        _targetLook.copy(presetTriggerRef.current.target);
        const alpha = 1 - Math.exp(-5.5 * rawDelta);
        activeCamera.position.lerp(_targetPos, alpha);
        controls.target.lerp(_targetLook, alpha);
        if (_vecTmp.copy(activeCamera.position).distanceTo(_targetPos) < 0.08) {
          presetTriggerRef.current = null;
        }
      }

      controls.update();
      renderer.render(scene, activeCamera);

      // Update projected 3D -> 2D DOM sensor labels cleanly clamped inside canvas bounds
      if (props.showLabels && props.showSensors && container) {
        const w = container.clientWidth || 800;
        const h = container.clientHeight || 480;
        for (const s of props.sensors) {
          const el = labelRefs.current[s.sensor_id];
          if (!el) continue;
          _projVec.set(s.position_3d[0], s.position_3d[1] + 0.62, s.position_3d[2]);
          _projVec.project(activeCamera);
          const visible = _projVec.z <= 1 && Math.abs(_projVec.x) <= 0.96 && Math.abs(_projVec.y) <= 0.92;
          if (!visible) {
            el.style.opacity = '0';
            el.style.pointerEvents = 'none';
          } else {
            const rawX = ((_projVec.x + 1) / 2) * w;
            const rawY = ((-_projVec.y + 1) / 2) * h;
            const px = Math.max(46, Math.min(w - 46, rawX));
            const py = Math.max(36, Math.min(h - 24, rawY));
            el.style.opacity = '1';
            el.style.pointerEvents = 'auto';
            el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
          }
        }
      }

      scheduleNextFrame();
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      controls.dispose();
      roadTex.dispose();
      waterTex.dispose();
      envTex.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      foamGeo.dispose();
      foamMat.dispose();
      bankGeo.dispose();
      bankMat.dispose();
      concreteMat.dispose();
      steelMat.dispose();
      cableMat.dispose();
      asphaltMat.dispose();
      girderGeo.dispose();
      roadSurfaceGeo.dispose();
      railGeo.dispose();
      ribGeo.dispose();
      expJointGeo.dispose();
      expJointMat.dispose();
      lampPostGeo.dispose();
      lampBulbGeo.dispose();
      lampBulbMat.dispose();
      gantryTexture.dispose();
      gantryScreenMat.dispose();
      portalPostGeo.dispose();
      portalCrossGeo.dispose();
      portalBoardGeo.dispose();
      faceGeo.dispose();
      centralMastGeo.dispose();
      centralHousingGeo.dispose();
      centralFaceGeo.dispose();
      beaconLampGeo.dispose();
      gantryStrobeMat.dispose();
      supportDropGeo.dispose();
      barrierPostGeo.dispose();
      barrierArmGeo.dispose();
      barrierArmMat.dispose();
      capGeo.dispose();
      colGeo.dispose();
      footingGeo.dispose();
      cutwaterGeo.dispose();
      loadBarGeo.dispose();
      loadMat.dispose();
      beaconGeo.dispose();
      ringGeo.dispose();
      placedPinGeo.dispose();
      placedPinMat.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      zoneWireMeshes.forEach((z) => {
        z.geo.dispose();
        z.mat.dispose();
      });
      zoneHeatMeshes.forEach((z) => {
        z.geo.dispose();
        z.mat.dispose();
      });
      Object.values(sensorMeshes).forEach((sm) => {
        sm.mat.dispose();
        sm.ringMat.dispose();
      });
      disposeObjectSubtree(superGroup);
      disposeObjectSubtree(customModelGroup);
      trafficFleet.dispose();
      scene.clear();
      renderer.dispose();
    };
  }, []);

  const openAlerts = alerts.filter((a) => a.status !== 'ACKNOWLEDGED');

  return (
    <div
      className={`relative w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 ${
        compact ? 'h-[340px] sm:h-[400px]' : 'h-[460px] sm:h-[560px] lg:h-[620px]'
      }`}
    >
      <div ref={mountRef} className="w-full h-full" />

      {/* Projected 3D Floating Sensor Labels Overlay (Walkthrough Aliases + Values) */}
      {showLabels && showSensors && !webglError && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden z-[5]">
          {sensors.map((s) => {
            const r = readingsMap.get(s.sensor_id);
            const selected = selectedSensorId === s.sensor_id;
            const tone =
              r?.status === 'CRITICAL'
                ? 'border-rose-500/80 text-rose-600 dark:text-rose-300'
                : r?.status === 'WARNING' || r?.status === 'STALE'
                ? 'border-amber-500/80 text-amber-600 dark:text-amber-300'
                : 'border-slate-300/90 dark:border-slate-700/90 text-slate-800 dark:text-slate-100';

            return (
              <button
                key={s.sensor_id}
                ref={(el) => {
                  labelRefs.current[s.sensor_id] = el;
                }}
                type="button"
                onClick={() => onSelectSensor(s.sensor_id)}
                style={{ opacity: 0 }}
                className={`absolute top-0 left-0 px-1.5 py-0.5 rounded border text-[10px] font-mono bg-white/95 dark:bg-slate-900/95 shadow-xs transition-opacity whitespace-nowrap cursor-pointer ${tone} ${
                  selected ? 'ring-2 ring-sky-500 font-semibold' : ''
                }`}
              >
                <span>{getSensorAlias(s)}</span>
                <span className="mx-1 text-slate-400">·</span>
                <span className="tabular-nums">{r ? `${r.calibrated_value}${s.unit}` : '—'}</span>
              </button>
            );
          })}
        </div>
      )}

      {webglError && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100/95 dark:bg-slate-950/95 p-6 text-center z-20">
          <div>
            <p className="font-display font-semibold text-slate-900 dark:text-slate-100">{webglError}</p>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Sensor telemetry and alert controls remain active across all views.
            </p>
          </div>
        </div>
      )}

      {/* Top Viewport Strip: Asset Spec + Walkthrough Quick Controls + Scenario Control Trigger */}
      <div className="pointer-events-none absolute top-3 left-3 right-3 z-10 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {customAsset ? customAsset.name : bridge.name}
          </span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-600 dark:text-slate-400 font-mono text-[11px]">
            {customAsset
              ? `Custom ${customAsset.format.toUpperCase()}`
              : `${bridge.bridge_type} · ${bridge.span_meters}m`}
          </span>
          {sensorPlacementMode && (
            <>
              <span className="text-slate-400">·</span>
              <span className="text-sky-600 dark:text-sky-400 font-semibold">Click bridge deck to place sensor</span>
            </>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {hoveredSensor && (
            <div className="rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs shadow-sm">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                {hoveredSensor.id} · {hoveredSensor.label}
              </div>
              <div className="font-mono text-slate-600 dark:text-slate-300">{hoveredSensor.val}</div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setScenarioDrawerOpen(!scenarioDrawerOpen)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              scenarioDrawerOpen
                ? 'border-sky-600 bg-sky-600 text-white'
                : 'border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Scenarios</span>
          </button>
        </div>
      </div>

      {/* Inline Telemetry / Alerts / Events Quick Overlay when toggled from Dock */}
      {!compact && activeDockPanel !== 'none' && activeDockPanel !== 'replay' && (
        <div className="absolute top-14 left-3 z-10 w-80 max-w-[92%] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-3 shadow-md text-xs space-y-2">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
            <span className="font-display font-semibold uppercase tracking-wide text-[11px] text-slate-700 dark:text-slate-200">
              {activeDockPanel === 'telemetry'
                ? 'Live Telemetry Snapshot'
                : activeDockPanel === 'alerts'
                ? `Active Alerts (${openAlerts.length})`
                : 'Structural Event Feed'}
            </span>
            <button
              type="button"
              onClick={() => setActiveDockPanel('none')}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              Close
            </button>
          </div>

          {activeDockPanel === 'telemetry' && (
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] text-slate-500">Vibration</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">{metrics.vibrationG} g</div>
              </div>
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] text-slate-500">Strain</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">{metrics.strainMicro} µε</div>
              </div>
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] text-slate-500">Displacement</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">{metrics.displacementMm} mm</div>
              </div>
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                <div className="text-[10px] text-slate-500">Load / Temp</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {metrics.loadKn} kN · {metrics.temperatureC}°C
                </div>
              </div>
            </div>
          )}

          {activeDockPanel === 'alerts' && (
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {openAlerts.length === 0 ? (
                <div className="text-slate-500 py-2">No unacknowledged alarms active.</div>
              ) : (
                openAlerts.slice(0, 5).map((a) => (
                  <div key={a.alert_id} className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                    <div className="flex justify-between font-mono text-[10px]">
                      <span className={a.severity === 'CRITICAL' ? 'text-rose-500 font-bold' : 'text-amber-500 font-bold'}>
                        {a.severity}
                      </span>
                      <span className="text-slate-500">{a.zone_id}</span>
                    </div>
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{a.cause}</div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeDockPanel === 'events' && (
            <div className="space-y-1.5 max-h-44 overflow-y-auto font-mono text-[11px]">
              {readings.slice(0, 6).map((r) => (
                <div key={r.sensor_id} className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                  <span>
                    {r.sensor_id} ({r.zone_id})
                  </span>
                  <span>
                    {r.calibrated_value} {r.unit} · {r.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Unified Walkthrough + Camera Dock */}
      <div className="absolute bottom-2 sm:bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[96%]">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="mb-1 flex items-center gap-1.5 rounded-t-lg border border-b-0 border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-3 py-1.5 sm:py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 transition-colors cursor-pointer whitespace-nowrap"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {dockCollapsed ? 'Show Twin Controls' : 'Hide Twin Controls'}
        </button>

        {!dockCollapsed && (
          <div className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 sm:px-3 py-2 shadow-sm max-w-full overflow-x-auto">
            {/* Row 1: Camera Presets + 11 Walkthrough Toggles */}
            <div className="flex flex-nowrap sm:flex-wrap items-center justify-start sm:justify-center gap-1 w-max sm:w-auto">
              <Compass className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
              {(Object.keys(CAMERA_PRESETS) as CameraPresetKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleSelectPreset(key)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activePreset === key
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {CAMERA_PRESETS[key].label}
                </button>
              ))}

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 hidden sm:block" />

              <button
                type="button"
                onClick={() =>
                  setCameraProjection(cameraProjection === 'perspective' ? 'orthographic' : 'perspective')
                }
                className={`px-2 py-1 text-[11px] font-mono font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  cameraProjection === 'orthographic'
                    ? 'border-sky-500 bg-sky-600 text-white'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {cameraProjection === 'orthographic' ? 'Ortho' : 'Persp'}
              </button>

              <button
                type="button"
                onClick={() => setShowSensors(!showSensors)}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  showSensors ? 'bg-teal-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Radio className="w-3 h-3" />
                Sensors
              </button>

              <button
                type="button"
                onClick={() => setShowTraffic(!showTraffic)}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  showTraffic && !hideVehicles
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Car className="w-3 h-3" />
                Vehicles
              </button>

              <button
                type="button"
                onClick={() => setShowZones(!showZones)}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  showZones ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Box className="w-3 h-3" />
                Zones
              </button>

              <button
                type="button"
                onClick={() => setSensorPlacementMode(!sensorPlacementMode)}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  sensorPlacementMode
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <MapPin className="w-3 h-3" />
                Place
              </button>

              <button
                type="button"
                onClick={() => setActiveDockPanel('telemetry')}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  activeDockPanel === 'telemetry'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <BarChart2 className="w-3 h-3" />
                Telemetry
              </button>

              <button
                type="button"
                onClick={() => setShowLoadVectors(!showLoadVectors)}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  showLoadVectors
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Activity className="w-3 h-3" />
                Loading
              </button>

              <button
                type="button"
                onClick={() => setActiveDockPanel('alerts')}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  activeDockPanel === 'alerts'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <AlertTriangle className="w-3 h-3" />
                Alerts
              </button>

              <button
                type="button"
                onClick={() => setActiveDockPanel('events')}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  activeDockPanel === 'events'
                    ? 'bg-amber-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Bell className="w-3 h-3" />
                Events
              </button>

              <button
                type="button"
                onClick={() => setActiveDockPanel('replay')}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  activeDockPanel === 'replay'
                    ? 'bg-sky-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Film className="w-3 h-3" />
                Replay
              </button>
            </div>

            {/* Row 2: Secondary Layers (Labels, River, Heatmap, Explode, Import GLB/OBJ) + Playback Speed Bar */}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1 border-t border-slate-200/80 dark:border-slate-800 w-full">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowLabels(!showLabels)}
                  className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                    showLabels ? 'bg-sky-700 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Tag className="w-3 h-3" />
                  Labels
                </button>
                <button
                  type="button"
                  onClick={() => setShowRiver(!showRiver)}
                  className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                    showRiver ? 'bg-cyan-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Waves className="w-3 h-3" />
                  River
                </button>
                <button
                  type="button"
                  onClick={() => setShowHeatmap(!showHeatmap)}
                  className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                    showHeatmap ? 'bg-amber-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Thermometer className="w-3 h-3" />
                  Heatmap
                </button>
                {showHeatmap && (
                  <select
                    value={heatmapMode}
                    onChange={(e) => setHeatmapMode(e.target.value as HeatmapMode)}
                    className="rounded border border-amber-500/60 bg-slate-50 dark:bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-900 dark:text-slate-100 cursor-pointer"
                  >
                    {HEATMAP_MODES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}

                <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 px-1">
                  <Layers className="w-3 h-3 text-slate-400" />
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={exploded}
                    onChange={(e) => setExploded(Number(e.target.value))}
                    className="w-14 accent-sky-600 cursor-pointer"
                    title="Explode structural layers"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => setImportModalOpen(true)}
                  className="flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <FileBox className="w-3 h-3" />
                  GLB/OBJ
                </button>
              </div>

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 hidden md:block" />

              {/* Playback Speed & Global Pause & Sensor Online Status */}
              <div className="flex flex-wrap items-center gap-1">
                {onChangePlaybackSpeed &&
                  SPEEDS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => onChangePlaybackSpeed(sp)}
                      className={`px-1.5 py-0.5 text-[11px] font-mono rounded cursor-pointer ${
                        playbackSpeed === sp
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {sp}x
                    </button>
                  ))}

                <button
                  type="button"
                  onClick={() => setPlaybackPaused(!playbackPaused)}
                  className={`flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer ${
                    playbackPaused
                      ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {playbackPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                  {playbackPaused ? 'Resume' : 'Pause'}
                </button>

                <span className="px-2 py-0.5 text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  {onlineSensorCount}/{sensors.length} sensors
                </span>

                <button
                  type="button"
                  onClick={() => {
                    setExploded(0);
                    setBridgeMaterialMode('pbr-steel');
                    handleSelectPreset('overview');
                  }}
                  className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded cursor-pointer"
                  title="Reset view"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ImportBridgeModal open={importModalOpen} onClose={() => setImportModalOpen(false)} />
    </div>
  );
};
