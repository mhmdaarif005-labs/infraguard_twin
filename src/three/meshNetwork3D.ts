import * as THREE from 'three';
import type { MeshNodeRecord, MeshSnapshot, SensorDefinition } from '../types/infraguard';

/**
 * Lightweight 3D representation of the LoRaWAN mesh for the digital twin.
 * Nodes are placed from the authoritative mesh snapshot; packet hops are drawn
 * as temporary edges. The object is purely visual and is rebuilt on sync.
 */
export class MeshNetwork3DController {
  group = new THREE.Group();
  pickables: THREE.Object3D[] = [];
  private nodeObjects = new Map<string, THREE.Object3D>();
  private packetFlows: Array<{ sprite: THREE.Sprite; curve: THREE.CatmullRomCurve3; phase: number }> = [];

  update(
    _delta: number,
    simTime: number,
    paused: boolean,
    reducedMotion: boolean
  ): void {
    if (paused || reducedMotion) return;
    for (const flow of this.packetFlows) {
      const cycle = 3.4;
      const t = ((simTime / cycle + flow.phase) % 1 + 1) % 1;
      flow.sprite.position.copy(flow.curve.getPoint(t));
    }
  }

  getNodeAnchorPosition(nodeId: string, out: THREE.Vector3): boolean {
    const object = this.nodeObjects.get(nodeId);
    if (!object) return false;
    out.copy(object.position);
    return true;
  }

  dispose(): void {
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
  }

  sync(
    snapshot: MeshSnapshot | null,
    sensors: SensorDefinition[],
    selectedMeshNodeId: string | null,
    _darkMode: boolean
  ): void {
    this.group.clear();
    this.pickables = [];
    this.nodeObjects.clear();
    this.packetFlows = [];
    if (!snapshot) return;

    const nodes = snapshot.nodes || [];
    const positions = new Map<string, THREE.Vector3>();

    for (const node of nodes) {
      const pos = new THREE.Vector3(...node.position_3d);
      positions.set(node.node_id, pos);
      const isBase = Boolean(node.is_base_station);
      const color = isBase ? 0x0ea5e9 : node.online ? 0x22c55e : 0xef4444;
      const material = new THREE.MeshStandardMaterial({
        color,
        emissive: node.online ? new THREE.Color(color).multiplyScalar(0.25) : new THREE.Color(0x7f1d1d),
        emissiveIntensity: 0.5,
        roughness: 0.45,
        metalness: 0.15,
      });
      const radius = isBase ? 0.38 : 0.22;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), material);
      mesh.position.copy(pos);
      mesh.userData.meshNodeId = node.node_id;
      this.group.add(mesh);
      this.pickables.push(mesh);
      this.nodeObjects.set(node.node_id, mesh);

      if (selectedMeshNodeId === node.node_id) {
        const ringGeo = new THREE.RingGeometry(radius * 1.8, radius * 2.1, 32);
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
        const start = a.clone().add(new THREE.Vector3(0, 0.3, 0));
        const end = b.clone().add(new THREE.Vector3(0, 0.3, 0));
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y += 0.35;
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
      const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(28));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 }));
      this.group.add(line);

      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }));
      sprite.scale.set(0.16, 0.16, 1);
      sprite.position.copy(unique[0]);
      this.group.add(sprite);
      this.packetFlows.push({ sprite, curve, phase: (this.packetFlows.length % 5) * 0.17 });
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