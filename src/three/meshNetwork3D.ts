import * as THREE from 'three';
import type { MeshNodeRecord, MeshSnapshot, SensorDefinition } from '../types/infraguard';

/**
 * Lightweight 3D representation of the LoRaWAN mesh for the digital twin.
 * Nodes are placed from the authoritative mesh snapshot; the land base station
 * is a small building, and packets travel along curved, glowing paths with a
 * trail. The object is purely visual and is rebuilt on sync.
 */
export class MeshNetwork3DController {
  group = new THREE.Group();
  pickables: THREE.Object3D[] = [];
  private nodeObjects = new Map<string, THREE.Object3D>();
  private packetFlows: Array<{
    core: THREE.Sprite;
    glow: THREE.Sprite;
    trail: THREE.Sprite;
    curve: THREE.CatmullRomCurve3;
    phase: number;
  }> = [];
  private beacons: Array<{ mesh: THREE.Mesh; phase: number }> = [];

  update(_delta: number, simTime: number, paused: boolean, reducedMotion: boolean): void {
    if (paused || reducedMotion) return;
    for (const flow of this.packetFlows) {
      const cycle = 3.0;
      const t = ((simTime / cycle + flow.phase) % 1 + 1) % 1;
      flow.core.position.copy(flow.curve.getPoint(t));
      flow.glow.position.copy(flow.core.position);
      const trailT = (t - 0.06 + 1) % 1;
      flow.trail.position.copy(flow.curve.getPoint(trailT));
      const pulse = 1 + Math.sin(simTime * 3.2 + flow.phase * 12) * 0.08;
      flow.core.scale.setScalar(0.34 * pulse);
      flow.glow.scale.setScalar(1.15 * pulse);
      flow.trail.scale.setScalar(0.2);
    }
    for (const beacon of this.beacons) {
      const pulse = 0.55 + Math.sin(simTime * 2.4 + beacon.phase) * 0.25;
      const material = beacon.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = 0.65 + pulse * 0.35;
      beacon.mesh.scale.setScalar(0.9 + pulse * 0.2);
    }
  }

  getNodeAnchorPosition(nodeId: string, out: THREE.Vector3): boolean {
    const object = this.nodeObjects.get(nodeId);
    if (!object) return false;
    out.copy(object.position);
    return true;
  }

  private clear(): void {
    this.group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else if (material) material.dispose();
    });
    this.group.clear();
    this.pickables = [];
    this.nodeObjects.clear();
    this.packetFlows = [];
    this.beacons = [];
  }

  dispose(): void {
    this.clear();
  }

  private buildBaseStation(pos: THREE.Vector3, nodeId: string): THREE.Group {
    const building = new THREE.Group();
    building.position.copy(pos);
    building.userData.meshNodeId = nodeId;

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.55, metalness: 0.25 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.3 });
    const glassMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, toneMapped: false });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.8 });

    const plinth = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.22, 2.0), plinthMat);
    plinth.position.y = 0.11;
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.9, 1.3), bodyMat);
    body.position.y = 1.17;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.16, 1.65), darkMat);
    roof.position.y = 2.19;
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.055, 1.5, 6), darkMat);
    antenna.position.set(0.42, 2.95, 0);
    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.9, toneMapped: false })
    );
    beacon.position.set(0.42, 3.78, 0);

    const windowGeo = new THREE.BoxGeometry(0.62, 0.32, 0.06);
    const window1 = new THREE.Mesh(windowGeo, glassMat);
    window1.position.set(0, 1.35, 0.66);
    const window2 = new THREE.Mesh(windowGeo, glassMat);
    window2.position.set(0, 1.78, 0.66);

    building.add(plinth, body, roof, antenna, beacon, window1, window2);
    this.beacons.push({ mesh: beacon, phase: 0.7 });
    return building;
  }

  sync(
    snapshot: MeshSnapshot | null,
    sensors: SensorDefinition[],
    selectedMeshNodeId: string | null,
    _darkMode: boolean
  ): void {
    this.clear();
    if (!snapshot) return;

    const nodes = snapshot.nodes || [];
    const positions = new Map<string, THREE.Vector3>();

    for (const node of nodes) {
      const pos = new THREE.Vector3(...node.position_3d);
      positions.set(node.node_id, pos);
      const isBase = Boolean(node.is_base_station);

      if (isBase) {
        const building = this.buildBaseStation(pos, node.node_id);
        this.group.add(building);
        this.pickables.push(building);
        this.nodeObjects.set(node.node_id, building);
      } else {
        const color = node.online ? 0x22c55e : 0xef4444;
        const material = new THREE.MeshStandardMaterial({
          color,
          emissive: node.online ? new THREE.Color(color).multiplyScalar(0.25) : new THREE.Color(0x7f1d1d),
          emissiveIntensity: 0.5,
          roughness: 0.45,
          metalness: 0.15,
        });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), material);
        mesh.position.copy(pos);
        mesh.userData.meshNodeId = node.node_id;
        this.group.add(mesh);
        this.pickables.push(mesh);
        this.nodeObjects.set(node.node_id, mesh);
      }

      if (selectedMeshNodeId === node.node_id) {
        const ringRadius = isBase ? 1.9 : 0.45;
        const ringGeo = new THREE.RingGeometry(ringRadius * 0.8, ringRadius * 1.05, 32);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xfbbf24,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(pos).y += 0.05;
        this.group.add(ring);
      }
    }

    // Replay live traffic only. During failover the base is offline, so older
    // paths through it are history — replaying them makes packets look like
    // they are still routing to a dead base. Show buffered packets only,
    // cut off at the node holding them.
    const offlineBases = new Set(
      (snapshot.nodes || [])
        .filter((n) => n.is_base_station && n.online === false)
        .map((n) => n.node_id)
    );
    const isolated = offlineBases.size > 0 || snapshot.state?.base_station_online === false;
    const ranked = snapshot.packets
      .slice()
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const paths = (isolated ? ranked.filter((p) => p.delivery_status === 'BUFFERED') : ranked).slice(0, 8);

    for (const packet of paths) {
      let hopPath = packet.hop_path || [];
      if (packet.delivery_status === 'BUFFERED' && packet.buffered_by_node_id) {
        const idx = hopPath.indexOf(packet.buffered_by_node_id);
        if (idx >= 0) hopPath = hopPath.slice(0, idx + 1);
      }
      if (isolated && hopPath.some((id) => offlineBases.has(id))) continue;

      const points: THREE.Vector3[] = [];
      for (let i = 0; i < hopPath.length - 1; i += 1) {
        const a = positions.get(hopPath[i]);
        const b = positions.get(hopPath[i + 1]);
        if (!a || !b) continue;
        const start = a.clone().add(new THREE.Vector3(0, 0.45, 0));
        const end = b.clone().add(new THREE.Vector3(0, 0.45, 0));
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const dir = end.clone().sub(start);
        dir.y = 0;
        const len = dir.length();
        if (len > 0.001) {
          const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
          const bow = Math.min(2.4, 0.7 + len * 0.28);
          mid.x += side.x * bow;
          mid.z += side.z * bow;
          mid.y += 1.0 + Math.min(1.6, len * 0.22);
        }
        points.push(start, mid, end);
      }
      const unique = points.filter((p, i) => i === 0 || p.distanceToSquared(points[i - 1]) > 1e-6);
      if (unique.length < 2) continue;

      const color = packet.delivery_status === 'BUFFERED'
        ? 0xf59e0b
        : packet.delivery_status === 'DROPPED'
          ? 0xef4444
          : 0x38bdf8;
      const curve = new THREE.CatmullRomCurve3(unique);
      const samples = curve.getPoints(48);

      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 48, 0.05, 6, false),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        })
      );
      this.group.add(tube);

      const coreLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(samples),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35 })
      );
      this.group.add(coreLine);

      const core = new THREE.Sprite(
        new THREE.SpriteMaterial({ color, transparent: true, opacity: 1, depthTest: false, toneMapped: false })
      );
      core.scale.setScalar(0.34);
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({
          color,
          transparent: true,
          opacity: 0.35,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
          toneMapped: false,
        })
      );
      glow.scale.setScalar(1.2);
      const trail = new THREE.Sprite(
        new THREE.SpriteMaterial({ color, transparent: true, opacity: 0.3, depthTest: false, toneMapped: false })
      );
      trail.scale.setScalar(0.2);

      const start = curve.getPoint(0);
      core.position.copy(start);
      glow.position.copy(start);
      trail.position.copy(start);
      this.group.add(core, glow, trail);
      this.packetFlows.push({ core, glow, trail, curve, phase: (this.packetFlows.length % 5) * 0.17 });
    }

    // Tiny sensor markers make the mesh anchors meaningful in the scene.
    if (sensors.length > 0) {
      const sensorMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.85 });
      for (const sensor of sensors.slice(0, 24)) {
        const anchor = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), sensorMat);
        anchor.position.set(0, 0.55, 0);
        this.group.add(anchor);
      }
    }
  }
}