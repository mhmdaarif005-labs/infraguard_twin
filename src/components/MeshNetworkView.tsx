import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Radio,
  RefreshCw,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { MeshFaultCause, MeshPacketRecord, MeshSnapshot, MeshNodeRecord } from '../types/infraguard';
import { getLiveAnimatedPackets, getPacketPathForDisplay, isBaseIsolated } from '../mesh/liveFlow';

const fmt = (value: unknown, digits = 1) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
};

type Point2D = { x: number; y: number };

const project3D = (p: [number, number, number]): Point2D => ({
  x: (p[0] - p[2]) * 0.82,
  y: p[1] + (p[0] + p[2]) * 0.22,
});

type MeshNetworkViewProps = {
  meshSnapshot?: MeshSnapshot | null;
  onMeshSetBaseStation?: (online: boolean, cause?: MeshFaultCause) => Promise<void> | void;
  busy?: boolean;
};

const pathPointsFor = (
  packet: MeshPacketRecord,
  nodePositions: Map<string, Point2D>,
): Point2D[] => {
  let ids = packet.hop_path;
  if (packet.delivery_status === 'BUFFERED' && packet.buffered_by_node_id) {
    const idx = packet.hop_path.indexOf(packet.buffered_by_node_id);
    if (idx >= 0) ids = packet.hop_path.slice(0, idx + 1);
  }
  return ids
    .map((id) => nodePositions.get(id))
    .filter((p): p is Point2D => Boolean(p));
};

export const MeshNetworkView: React.FC<MeshNetworkViewProps> = ({
  meshSnapshot: externalSnapshot,
  onMeshSetBaseStation,
  busy = false,
}) => {
  const [fallbackSnapshot, setFallbackSnapshot] = useState<MeshSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const snapshot = externalSnapshot ?? fallbackSnapshot;

  useEffect(() => {
    if (externalSnapshot) {
      setLoading(false);
      return;
    }

    let alive = true;
    const load = async () => {
      try {
        const response = await fetch('/api/mesh/state', { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as MeshSnapshot;
        if (alive) {
          setFallbackSnapshot(data);
          setError(null);
        }
      } catch (err) {
        if (alive) setError((err as Error)?.message || String(err));
      } finally {
        if (alive) setLoading(false);
      }
    };

    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [externalSnapshot]);

  const online = snapshot?.nodes.filter((node) => node.online) || [];
  const offline = (snapshot?.nodes || []).filter((node) => !node.online);
  const base = snapshot?.nodes.find((node) => node.is_base_station) || null;
  const master = snapshot?.nodes.find((node) => node.role === 'MASTER') || null;
  const recentPackets = snapshot?.packets || [];
    const livePackets = getLiveAnimatedPackets(snapshot);
    const isolated = isBaseIsolated(snapshot);
    const liveIds = new Set(livePackets.map((p) => p.packet_id));
    const historyPackets = recentPackets.filter((p) => !liveIds.has(p.packet_id)).slice(0, 10);
    const recentFlow = livePackets;

  const nodePositions = new Map<string, Point2D>(
    (snapshot?.nodes || []).map((node) => [node.node_id, project3D(node.position_3d)]),
  );

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of nodePositions.values()) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 1;
    minY = 0;
    maxY = 1;
  }

  const toSvg = (p: Point2D): Point2D => ({
    x: 48 + ((p.x - minX) / (maxX - minX || 1)) * 804,
    y: 44 + ((p.y - minY) / (maxY - minY || 1)) * 396,
  });

  const nodeSvg = new Map<string, Point2D>();
  for (const [id, p] of nodePositions.entries()) nodeSvg.set(id, toSvg(p));

  const flowPaths = recentFlow
    .map((packet) => ({ packet, points: pathPointsFor(packet, nodeSvg) }))
    .filter((entry) => entry.points.length >= 2)
    .map((entry, index) => ({ ...entry, index }));

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">Mesh Network</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            LoRaWAN verified packet path · gateway and node health
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading ? (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Loading mesh…</span>
          ) : snapshot?.state.base_station_online ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" /> Base station online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5" /> Base station offline
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300">
          Could not load mesh state: {error}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Nodes online</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{online.length} / {snapshot?.nodes.length || 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Packets</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.total_delivered ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Verified</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.total_verified ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Buffered</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.buffered_count ?? 0}</div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-sky-500" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Live packet flow</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {snapshot?.state.mode || '—'} · {snapshot?.state.buffered_count ?? 0} buffered
                        {isolated && (
                          <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                            LIVE · BUFFERED ONLY
                          </span>
                        )}
                      </div>
                      {onMeshSetBaseStation && snapshot && (
                        <button
                          type="button"
                          disabled={busy || snapshot.state.mode === 'FLUSHING'}
                          onClick={() => void onMeshSetBaseStation(!snapshot.state.base_station_online, 'BASE_POWER_LOSS')}
                          className={`inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                            snapshot.state.base_station_online
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-emerald-600 hover:bg-emerald-700'
                          }`}
                        >
                          {snapshot.state.base_station_online ? (
                            <>
                              <WifiOff className="w-3 h-3" />
                              Cut Off Base
                            </>
                          ) : (
                            <>
                              <RefreshCw className="w-3 h-3" />
                              Reconnect
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

        <div className="mt-3 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_240px] gap-4 items-stretch">
          <svg
            viewBox="0 0 900 480"
            role="img"
            aria-label="Animated LoRa mesh packet flow"
            className="h-auto w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40"
          >
            {flowPaths.map(({ packet, points, index }) => {
              const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
              const color = packet.delivery_status === 'BUFFERED'
                ? '#f59e0b'
                : packet.delivery_status === 'DROPPED'
                  ? '#ef4444'
                  : '#38bdf8';
              return (
                <g key={packet.packet_id}>
                  {points.slice(1).map((p, i) => (
                    <line
                      key={`${packet.packet_id}-${i}`}
                      x1={points[i].x}
                      y1={points[i].y}
                      x2={p.x}
                      y2={p.y}
                      stroke={color}
                      strokeWidth={packet.delivery_status === 'BUFFERED' ? 1.5 : 2}
                      strokeOpacity={packet.delivery_status === 'BUFFERED' ? 0.5 : 0.35}
                      strokeDasharray={packet.delivery_status === 'BUFFERED' ? '4 4' : undefined}
                    />
                  ))}
                  <circle r="4.5" fill={color} opacity="0.95">
                    <animateMotion
                      path={d}
                      dur={`${2.8 + (index % 4) * 0.55}s`}
                      begin={`${(index % 6) * 0.65}s`}
                      repeatCount="indefinite"
                    />
                  </circle>
                </g>
              );
            })}

            {(snapshot?.nodes || []).map((node) => {
              const p = nodeSvg.get(node.node_id);
              if (!p) return null;
              const isBase = node.is_base_station;
              const isMaster = node.role === 'MASTER';
              const color = !node.online ? '#ef4444' : isBase || isMaster ? '#0ea5e9' : '#22c55e';
              return (
                <g key={node.node_id}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isBase || isMaster ? 9 : 7}
                    fill={color}
                    fillOpacity={node.online ? 0.95 : 0.25}
                    stroke={color}
                    strokeWidth={2}
                  />
                  <text
                    x={p.x}
                    y={p.y + (isBase || isMaster ? 20 : 17)}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    fill="#0f172a"
                    stroke="#f8fafc"
                    strokeWidth="3"
                    paintOrder="stroke"
                    style={{ pointerEvents: 'none' }}
                  >
                    {node.short_label || node.node_id}
                  </text>
                </g>
              );
            })}
          </svg>

          <div className="space-y-2 text-[11px] text-slate-600 dark:text-slate-400">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">Flow legend</div>
              <div className="mt-2 space-y-1.5">
                <div><span className="text-sky-500">●</span> verified / in-flight path</div>
                <div><span className="text-amber-500">●</span> buffered at a node</div>
                <div><span className="text-rose-500">●</span> dropped packet</div>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">Recent hops</div>
              <div className="mt-2 space-y-1 font-mono">
                {flowPaths.slice(0, 4).map(({ packet }) => (
                  <div key={packet.packet_id} className="truncate">
                    {packet.origin_node_id} → {packet.hop_path[packet.hop_path.length - 1]}
                  </div>
                ))}
                {flowPaths.length === 0 && <div>No recent packet paths.</div>}
              </div>
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">
              Animated from the live mesh snapshot. Buffers show the hop to the buffering node.
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="flex items-center gap-2">
          <Wifi className="w-4 h-4 text-slate-400" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Nodes</div>
        </div>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
          {(snapshot?.nodes || []).map((node: MeshNodeRecord) => (
            <div key={node.node_id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {node.is_base_station ? <Radio className="w-3.5 h-3.5 text-sky-500" /> : <Activity className="w-3.5 h-3.5 text-slate-400" />}
                  {node.short_label || node.node_id}
                </div>
                <span className={`h-2 w-2 rounded-full ${node.online ? 'bg-emerald-500' : 'bg-rose-500'}`} title={node.online ? 'online' : 'offline'} />
              </div>
              <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                {node.role} · RSSI {fmt(node.rssi_dbm)} dBm · SNR {fmt(node.snr_db)} dB · {fmt(node.battery_pct, 0)}%
              </div>
            </div>
          ))}
        </div>
        {offline.length > 0 && (
          <div className="mt-2 text-[11px] text-rose-600 dark:text-rose-400">
            Offline: {offline.map((node) => node.short_label || node.node_id).join(', ')}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-slate-400" />
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Live packets</div>
                    {isolated && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                        BUFFERED ONLY · HISTORY BELOW
                      </span>
                    )}
                  </div>
                  <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-[11px]">
                      <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="px-2 py-1.5 text-left font-medium">Packet</th>
                          <th className="px-2 py-1.5 text-left font-medium">Origin</th>
                          <th className="px-2 py-1.5 text-left font-medium">Hops</th>
                          <th className="px-2 py-1.5 text-left font-medium">Status</th>
                          <th className="px-2 py-1.5 text-right font-medium">RSSI</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {livePackets.slice(0, 10).map((packet) => {
                          const hops = getPacketPathForDisplay(packet);
                          return (
                            <tr key={packet.packet_id}>
                              <td className="px-2 py-1.5 font-mono text-slate-600 dark:text-slate-300">{packet.packet_id.slice(0, 12)}</td>
                              <td className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{packet.origin_sensor_id}</td>
                              <td className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{hops.join(' → ') || '—'}</td>
                              <td className="px-2 py-1.5">
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  packet.delivery_status === 'BUFFERED'
                                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                }`}>
                                  {packet.delivery_status}
                                </span>
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-slate-600 dark:text-slate-300">{fmt(packet.rssi_dbm)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {livePackets.length === 0 && <div className="p-3 text-center text-[11px] text-slate-500 dark:text-slate-400">No live packet paths.</div>}
                  </div>

                  {historyPackets.length > 0 && (
                    <div className="mt-3 border-t border-slate-200 dark:border-slate-800 pt-3">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">History (not live)</div>
                      <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 opacity-80">
                        <table className="w-full text-[11px]">
                          <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                            <tr>
                              <th className="px-2 py-1.5 text-left font-medium">Packet</th>
                              <th className="px-2 py-1.5 text-left font-medium">Origin</th>
                              <th className="px-2 py-1.5 text-left font-medium">Full path</th>
                              <th className="px-2 py-1.5 text-left font-medium">Status</th>
                              <th className="px-2 py-1.5 text-right font-medium">RSSI</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {historyPackets.map((packet) => (
                              <tr key={packet.packet_id}>
                                <td className="px-2 py-1.5 font-mono text-slate-500 dark:text-slate-400">{packet.packet_id.slice(0, 12)}</td>
                                <td className="px-2 py-1.5 text-slate-500 dark:text-slate-400">{packet.origin_sensor_id}</td>
                                <td className="px-2 py-1.5 text-slate-500 dark:text-slate-400">{packet.hop_path.join(' → ') || '—'}</td>
                                <td className="px-2 py-1.5 text-slate-500 dark:text-slate-400">{packet.delivery_status}</td>
                                <td className="px-2 py-1.5 text-right font-mono text-slate-500 dark:text-slate-400">{fmt(packet.rssi_dbm)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-400" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Band plan & master</div>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
            <div>Band</div><div className="text-right font-mono">{snapshot?.band_plan.base_frequency_mhz ? `${snapshot.band_plan.base_frequency_mhz} MHz` : '—'}</div>
            <div>Bandwidth</div><div className="text-right font-mono">{snapshot?.band_plan.bandwidth_khz ?? '—'} kHz</div>
            <div>Active master</div><div className="text-right font-mono">{master?.short_label || snapshot?.state.active_master_id || '—'}</div>
            <div>Sub-master</div><div className="text-right font-mono">{snapshot?.state.sub_master_id || '—'}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MeshNetworkView;