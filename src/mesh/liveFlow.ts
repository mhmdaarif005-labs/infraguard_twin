import type { MeshNodeRecord, MeshPacketRecord, MeshSnapshot } from '../types/infraguard';

/**
 * Shared live-mesh rules so the 3D twin and the Mesh Network tab can never
 * disagree about what is currently flowing.
 */

export function getOfflineBaseIds(nodes: MeshNodeRecord[] | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes || []) {
    if (node.is_base_station && node.online === false) ids.add(node.node_id);
  }
  return ids;
}

export function isBaseIsolated(snapshot: MeshSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  if (getOfflineBaseIds(snapshot.nodes).size > 0) return true;
  return snapshot.state?.base_station_online === false || snapshot.state?.mode === 'FAILOVER';
}

/** The packets allowed to animate in the live view: latest 8, or only buffered
 *  packets during failover/base-off so old paths through the base stay hidden. */
export function getLiveAnimatedPackets(snapshot: MeshSnapshot | null | undefined): MeshPacketRecord[] {
  if (!snapshot) return [];
  const ranked = [...snapshot.packets].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  );
  const live = isBaseIsolated(snapshot) ? ranked.filter((p) => p.delivery_status === 'BUFFERED') : ranked;
  return live.slice(0, 8);
}

/** Buffered packets are drawn/listed only up to the node holding them. */
export function getPacketPathForDisplay(packet: MeshPacketRecord): string[] {
  if (packet.delivery_status === 'BUFFERED' && packet.buffered_by_node_id) {
    const idx = packet.hop_path.indexOf(packet.buffered_by_node_id);
    if (idx >= 0) return packet.hop_path.slice(0, idx + 1);
  }
  return packet.hop_path;
}