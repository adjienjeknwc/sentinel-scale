"use client";

import React, { useState, useEffect, useRef, useMemo } from "react";
import * as d3 from "d3";
import { 
  Shield, 
  Activity, 
  AlertTriangle, 
  CheckCircle, 
  Clock, 
  Server, 
  RefreshCw, 
  Search,
  ChevronRight,
  Database,
  Wifi,
  WifiOff
} from "lucide-react";

interface TelemetryLog {
  id: string;
  client_ip: string;
  request_method: string;
  request_path: string;
  latency_ms: number;
  timestamp: string;
  risk_tier: number;
  risk_score: number;
  anomaly_reason: string;
}

interface ThreatSignature {
  id: string;
  raw_payload: string;
  threat_category: string;
  risk_score: number;
  timestamp: string;
  risk_tier: number;
  anomaly_reason: string;
  x: number;
  y: number;
}

export default function DashboardPage() {
  const [logs, setLogs] = useState<TelemetryLog[]>([]);
  const [threats, setThreats] = useState<ThreatSignature[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [wsStatus, setWsStatus] = useState<"connecting" | "connected" | "disconnected">("disconnected");
  
  // Historical count offset to maintain accurate counters when memory cleanup occurs
  const [historicalOffset, setHistoricalOffset] = useState(0);

  // State for inspecting selected log or threat signature
  const [selectedThreat, setSelectedThreat] = useState<ThreatSignature | null>(null);
  const [selectedLog, setSelectedLog] = useState<TelemetryLog | null>(null);
  
  const [searchTerm, setSearchTerm] = useState("");
  const [activeTab, setActiveTab] = useState<"all" | "tier1" | "tier2" | "tier3">("all");
  
  // D3 SVGSVGElement and HTMLCanvasElement references
  const d3Container = useRef<SVGSVGElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Virtualized list layout parameters
  const [scrollTop, setScrollTop] = useState(0);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const rowHeight = 45;
  const visibleHeight = 280;

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  };

  // Fetch telemetry logs and adversarial threats list from FastAPI
  const fetchLogs = async () => {
    try {
      const response = await fetch("http://localhost:8000/logs");
      if (response.ok) {
        const data = await response.json();
        
        // State Compaction Optimization: If logs length exceeds 1000, keep latest 900 and compact
        const newTelemetry = data.telemetry || [];
        setLogs(prev => {
          let updated = [...newTelemetry];
          if (updated.length > 1000) {
            const dropCount = updated.length - 900;
            setHistoricalOffset(prevOffset => prevOffset + dropCount);
            updated = updated.slice(0, 900);
          }
          return updated;
        });

        const newThreats = data.threats || [];
        setThreats(prev => {
          let updated = [...newThreats];
          if (updated.length > 1000) {
            updated = updated.slice(0, 900);
          }
          return updated;
        });
      }
    } catch (err) {
      console.error("Failed to fetch logs:", err);
    }
  };

  useEffect(() => {
    fetchLogs();
    const interval = setInterval(fetchLogs, 5000); // refresh list every 5s
    return () => clearInterval(interval);
  }, []);

  // Connect client WebSocket to stream manager boundary
  useEffect(() => {
    let ws: WebSocket;
    const connectWs = () => {
      setWsStatus("connecting");
      ws = new WebSocket("ws://localhost:8000/alerts");

      ws.onopen = () => {
        setWsStatus("connected");
        console.log("Connected to SentinelScale alerts websocket.");
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.event === "anomaly_alert") {
            const newAlert = message.data;
            setAlerts(prev => [newAlert, ...prev].slice(0, 5));
            fetchLogs();
          }
        } catch (e) {
          console.error("Failed to parse websocket message:", e);
        }
      };

      ws.onclose = () => {
        setWsStatus("disconnected");
        console.log("WebSocket disconnected. Reconnecting in 3s...");
        setTimeout(connectWs, 3000);
      };

      ws.onerror = (err) => {
        console.error("WebSocket error:", err);
        ws.close();
      };
    };

    connectWs();
    return () => {
      if (ws) {
        if (ws.readyState === WebSocket.CONNECTING) {
          ws.onopen = () => {
            try { ws.close(); } catch (e) {}
          };
        } else {
          try { ws.close(); } catch (e) {}
        }
      }
    };
  }, []);

  // Performance calculations
  const stats = useMemo(() => {
    // Total Count includes historical offset to preserve monotonic increments
    const totalCount = logs.length + historicalOffset;
    
    // Average Latency
    const sumLatency = logs.reduce((acc, curr) => acc + (curr.latency_ms || 0), 0);
    const avgLatency = logs.length > 0 ? Math.round(sumLatency / logs.length) : 0;
    
    // Throughput per second calculated on a moving window of recent requests
    const now = new Date();
    const recentLogs = logs.filter(l => {
      const logTime = new Date(l.timestamp);
      return now.getTime() - logTime.getTime() < 30000; // last 30s
    });
    const throughput = parseFloat((recentLogs.length / 30).toFixed(1));

    // Threat details counts
    const criticalThreats = threats.filter(t => t.risk_tier === 3).length;
    const suspiciousThreats = threats.filter(t => t.risk_tier === 2).length;

    return { totalCount, avgLatency, throughput, criticalThreats, suspiciousThreats };
  }, [logs, threats, historicalOffset]);

  // Render Adversarial Threat Map (Dual-mode D3.js: SVG for <500, Canvas for >=500 points)
  useEffect(() => {
    if (threats.length === 0) return;

    const width = 500;
    const height = 300;
    const margin = { top: 20, right: 20, bottom: 30, left: 40 };

    // Get scales bounds
    const xCoords = threats.map(t => t.x);
    const yCoords = threats.map(t => t.y);

    const xMin = d3.min(xCoords) || -1.0;
    const xMax = d3.max(xCoords) || 1.0;
    const yMin = d3.min(yCoords) || -1.0;
    const yMax = d3.max(yCoords) || 1.0;

    const xScale = d3.scaleLinear()
      .domain([xMin - 0.2, xMax + 0.2])
      .range([margin.left, width - margin.right]);

    const yScale = d3.scaleLinear()
      .domain([yMin - 0.2, yMax + 0.2])
      .range([height - margin.bottom, margin.top]);

    const tooltip = d3.select("#scatterplot-tooltip");

    if (threats.length > 500) {
      // HTML5 Canvas Mode for Production-scale performance
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.clearRect(0, 0, width, height);

      // Draw Grid Lines on Canvas
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1;
      
      xScale.ticks(10).forEach(tick => {
        ctx.beginPath();
        ctx.moveTo(xScale(tick), margin.top);
        ctx.lineTo(xScale(tick), height - margin.bottom);
        ctx.stroke();
      });

      yScale.ticks(6).forEach(tick => {
        ctx.beginPath();
        ctx.moveTo(margin.left, yScale(tick));
        ctx.lineTo(width - margin.right, yScale(tick));
        ctx.stroke();
      });

      // Draw Nodes on Canvas
      threats.forEach(d => {
        ctx.beginPath();
        const cx = xScale(d.x);
        const cy = yScale(d.y);
        const r = d.risk_tier === 3 ? 5 : 3.5;
        
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        ctx.fillStyle = d.risk_tier === 3 ? "#ef4444" : "#f59e0b";
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
      });

      // Interactive Hover and Click handler for Canvas
      const handleCanvasInteraction = (event: MouseEvent, isClick = false) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = ((event.clientX - rect.left) / rect.width) * width;
        const mouseY = ((event.clientY - rect.top) / rect.height) * height;

        let closest: ThreatSignature | null = null;
        let minDist = 15;

        threats.forEach(t => {
          const tx = xScale(t.x);
          const ty = yScale(t.y);
          const dist = Math.sqrt((tx - mouseX) ** 2 + (ty - mouseY) ** 2);
          if (dist < minDist) {
            minDist = dist;
            closest = t;
          }
        });

        if (closest) {
          const d: ThreatSignature = closest;
          if (isClick) {
            setSelectedThreat(d);
            setSelectedLog(null);
          } else {
            tooltip.style("opacity", 1)
              .html(`
                <div class="text-xs p-2.5 bg-slate-950 border border-slate-800 rounded shadow-lg text-slate-100 max-w-xs">
                  <p class="font-bold text-indigo-400">${d.threat_category}</p>
                  <p class="mt-1">Score: <span class="font-semibold text-slate-200">${(d.risk_score * 100).toFixed(0)}%</span></p>
                  <p class="text-[10px] mt-1 text-slate-400 truncate">${d.raw_payload}</p>
                </div>
              `);

            const canvasRect = canvas.getBoundingClientRect();
            tooltip
              .style("left", `${event.clientX - canvasRect.left + 15}px`)
              .style("top", `${event.clientY - canvasRect.top + 15}px`);
          }
        } else {
          if (!isClick) {
            tooltip.style("opacity", 0);
          }
        }
      };

      canvas.onmousemove = (e) => handleCanvasInteraction(e, false);
      canvas.onmouseleave = () => tooltip.style("opacity", 0);
      canvas.onclick = (e) => handleCanvasInteraction(e, true);

    } else {
      // SVG Mode for Rich Animations (< 500 nodes)
      const svg = d3.select(d3Container.current);
      svg.selectAll("*").remove();

      // Grid lines
      svg.append("g")
        .attr("class", "grid-lines opacity-10")
        .attr("stroke", "#ffffff")
        .selectAll("line")
        .data(xScale.ticks(10))
        .enter().append("line")
        .attr("x1", d => xScale(d))
        .attr("y1", margin.top)
        .attr("x2", d => xScale(d))
        .attr("y2", height - margin.bottom);

      svg.append("g")
        .attr("class", "grid-lines opacity-10")
        .attr("stroke", "#ffffff")
        .selectAll("line")
        .data(yScale.ticks(6))
        .enter().append("line")
        .attr("x1", margin.left)
        .attr("y1", d => yScale(d))
        .attr("x2", width - margin.right)
        .attr("y2", d => yScale(d));

      // Append Nodes
      svg.append("g")
        .selectAll("circle")
        .data(threats)
        .enter()
        .append("circle")
        .attr("cx", d => xScale(d.x))
        .attr("cy", d => yScale(d.y))
        .attr("r", d => d.risk_tier === 3 ? 9 : 7)
        .attr("fill", d => d.risk_tier === 3 ? "#ef4444" : "#f59e0b")
        .attr("stroke", "#0f172a")
        .attr("stroke-width", 1.5)
        .attr("class", "cursor-pointer transition-all duration-150 hover:scale-150")
        .on("mouseover", (event, d) => {
          tooltip.style("opacity", 1)
            .html(`
              <div class="text-xs p-2.5 bg-slate-950 border border-slate-800 rounded shadow-lg text-slate-100 max-w-xs">
                <p class="font-bold text-indigo-400">${d.threat_category}</p>
                <p class="mt-1">Score: <span class="font-semibold text-slate-200">${(d.risk_score * 100).toFixed(0)}%</span></p>
                <p class="text-[10px] mt-1 text-slate-400 truncate">${d.raw_payload}</p>
              </div>
            `);
        })
        .on("mousemove", (event) => {
          const svgRect = d3Container.current?.getBoundingClientRect();
          if (svgRect) {
            tooltip
              .style("left", `${event.clientX - svgRect.left + 15}px`)
              .style("top", `${event.clientY - svgRect.top + 15}px`);
          }
        })
        .on("mouseleave", () => {
          tooltip.style("opacity", 0);
        })
        .on("click", (event, d) => {
          setSelectedThreat(d);
          setSelectedLog(null);
        });
    }

  }, [threats]);

  // Filter list logs
  const filteredLogs = useMemo(() => {
    return logs.filter(log => {
      const matchesSearch = 
        log.request_path.toLowerCase().includes(searchTerm.toLowerCase()) ||
        log.client_ip.includes(searchTerm) ||
        log.anomaly_reason.toLowerCase().includes(searchTerm.toLowerCase());
      
      if (activeTab === "all") return matchesSearch;
      if (activeTab === "tier1") return matchesSearch && log.risk_tier === 1;
      if (activeTab === "tier2") return matchesSearch && log.risk_tier === 2;
      if (activeTab === "tier3") return matchesSearch && log.risk_tier === 3;
      return matchesSearch;
    });
  }, [logs, searchTerm, activeTab]);

  return (
    <div className="flex-1 flex flex-col p-6 space-y-6 max-w-7xl mx-auto w-full">
      {/* Header operations grid */}
      <header className="flex justify-between items-center border-b border-slate-800 pb-4">
        <div className="flex items-center space-x-3">
          <Shield className="w-8 h-8 text-blue-500 animate-pulse" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight bg-gradient-to-r from-blue-400 to-indigo-400 bg-clip-text text-transparent">
              SentinelScale Gatekeeper Dashboard
            </h1>
            <p className="text-xs text-slate-400 font-mono">Distributed Multi-Tier Risk Routing Gateway Operations</p>
          </div>
        </div>
        
        <div className="flex items-center space-x-4">
          <div className="flex items-center space-x-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg text-xs font-mono">
            {wsStatus === "connected" ? (
              <>
                <Wifi className="w-4 h-4 text-emerald-500" />
                <span className="text-emerald-400 font-medium">STREAM ONLINE</span>
              </>
            ) : wsStatus === "connecting" ? (
              <>
                <RefreshCw className="w-4 h-4 text-amber-500 animate-spin" />
                <span className="text-amber-400 font-medium">CONNECTING BOUNDARY</span>
              </>
            ) : (
              <>
                <WifiOff className="w-4 h-4 text-rose-500 animate-pulse" />
                <span className="text-rose-400 font-medium">CONNECTION OFFLINE</span>
              </>
            )}
          </div>
          <button 
            onClick={fetchLogs}
            className="flex items-center space-x-1.5 bg-slate-900 border border-slate-800 hover:bg-slate-800 px-3 py-1.5 rounded-lg text-xs cursor-pointer font-semibold transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>FORCE REFRESH</span>
          </button>
        </div>
      </header>

      {/* Real-Time Attention-Grabbing Alert Element */}
      {alerts.length > 0 && (
        <section className="glass-alert rounded-xl p-4 animate-pulse">
          <div className="flex items-start space-x-3">
            <AlertTriangle className="w-6 h-6 text-red-500 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h2 className="text-sm font-bold text-red-400 tracking-wider">ALERT: CONFIRMED TIER-3 SEMANTIC THREAT</h2>
              <p className="text-xs text-red-200 mt-1">Zero-day injection payload caught downstream and quarantined.</p>
              <div className="mt-3 space-y-2 max-h-32 overflow-y-auto">
                {alerts.map((alert, idx) => (
                  <div 
                    key={idx} 
                    className="flex justify-between items-center bg-slate-950/70 p-2.5 rounded border border-red-500/25 text-xs font-mono cursor-pointer hover:bg-slate-900/60"
                    onClick={() => {
                      setSelectedThreat({
                        id: alert.id,
                        raw_payload: alert.payload || "[Empty / Truncated Payload Body]",
                        threat_category: alert.anomaly_reason,
                        risk_score: alert.risk_score,
                        timestamp: alert.timestamp,
                        risk_tier: alert.risk_tier,
                        anomaly_reason: alert.anomaly_reason,
                        x: 0,
                        y: 0
                      });
                      setSelectedLog(null);
                    }}
                  >
                    <div>
                      <span className="font-semibold text-slate-300">Origin IP: {alert.client_ip}</span>
                      <span className="mx-2 text-slate-500">|</span>
                      <span className="text-red-300">{alert.request_method} {alert.request_path}</span>
                    </div>
                    <span className="bg-red-950 text-red-400 px-2 py-0.5 rounded border border-red-500/40 text-[10px] font-bold">
                      {(alert.risk_score * 100).toFixed(0)}% THREAT CONFIDENCE
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Numeric Performance Matrix / Systems Status Grid */}
      <section className="grid grid-cols-2 md:grid-cols-5 gap-4 font-mono">
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <span className="text-slate-400 text-[10px] tracking-widest">TOTAL TELEMETRY</span>
          <span className="text-2xl font-bold mt-2 text-blue-400">{stats.totalCount}</span>
        </div>
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <span className="text-slate-400 text-[10px] tracking-widest">AVERAGE LATENCY</span>
          <div className="flex items-baseline mt-2 space-x-1">
            <span className="text-2xl font-bold text-indigo-400">{stats.avgLatency}</span>
            <span className="text-xs text-slate-500">ms</span>
          </div>
        </div>
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <span className="text-slate-400 text-[10px] tracking-widest">THROUGHPUT</span>
          <div className="flex items-baseline mt-2 space-x-1">
            <span className="text-2xl font-bold text-emerald-400">{stats.throughput}</span>
            <span className="text-xs text-slate-500">req/s</span>
          </div>
        </div>
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <span className="text-slate-400 text-[10px] tracking-widest">TIER-2 SUSPICIOUS</span>
          <span className="text-2xl font-bold mt-2 text-amber-500">{stats.suspiciousThreats}</span>
        </div>
        <div className="glass rounded-xl p-4 flex flex-col justify-between">
          <span className="text-slate-400 text-[10px] tracking-widest">TIER-3 ANOMALIES</span>
          <span className="text-2xl font-bold mt-2 text-rose-500">{stats.criticalThreats}</span>
        </div>
      </section>

      {/* Workspace Area */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Adversarial Threat Map (Dual-mode Component) */}
        <section className="lg:col-span-1 glass rounded-xl p-5 flex flex-col relative h-[360px]">
          <div className="flex justify-between items-center mb-3">
            <div className="flex items-center space-x-1.5">
              <Database className="w-4 h-4 text-indigo-400" />
              <h2 className="text-sm font-semibold tracking-wider uppercase text-slate-300">Semantic Threat Clusters Map</h2>
            </div>
            <span className="text-[10px] text-slate-500 font-mono">
              {threats.length > 500 ? "HTML5 Canvas (Fast Draw)" : "D3.js SVG Vector"}
            </span>
          </div>
          
          <div className="flex-1 flex items-center justify-center relative bg-slate-950/50 rounded-lg border border-slate-900 overflow-hidden">
            {threats.length === 0 ? (
              <div className="text-xs text-slate-600 font-mono text-center">
                Waiting for threat signature mappings...
              </div>
            ) : threats.length > 500 ? (
              <canvas ref={canvasRef} width="500" height="300" className="w-full h-full cursor-pointer"></canvas>
            ) : (
              <svg ref={d3Container} width="100%" height="100%" viewBox="0 0 500 300" className="w-full h-full"></svg>
            )}
            <div id="scatterplot-tooltip" className="absolute pointer-events-none opacity-0 transition-opacity duration-150 z-55"></div>
          </div>
        </section>

        {/* Real-time scrolling virtualized security logs */}
        <section className="lg:col-span-2 glass rounded-xl p-5 flex flex-col h-[360px]">
          <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center space-y-2 sm:space-y-0 sm:space-x-4 mb-4 font-mono text-xs">
            <div className="flex space-x-2 border-b border-slate-800 pb-1">
              <button
                onClick={() => setActiveTab("all")}
                className={`px-3 py-1 font-semibold cursor-pointer border-b-2 transition ${
                  activeTab === "all" ? "border-blue-500 text-blue-400" : "border-transparent text-slate-400"
                }`}
              >
                ALL TELEMETRY (VIRTUALIZED)
              </button>
            </div>
            <div className="relative flex-1 max-w-xs">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Filter logs by IP/Endpoint..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-slate-950/70 border border-slate-800 rounded-lg pl-9 pr-4 py-1.5 text-xs text-slate-100 font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Virtualized Table Scroll Container */}
          <div 
            ref={tableContainerRef}
            onScroll={onScroll}
            className="flex-1 overflow-y-auto border border-slate-900 rounded-lg relative"
            style={{ height: `${visibleHeight}px` }}
          >
            {filteredLogs.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-600 font-mono">
                No active traffic monitored.
              </div>
            ) : (
              <div style={{ height: `${35 + filteredLogs.length * rowHeight}px`, position: "relative" }}>
                <table className="w-full text-left text-xs border-collapse font-mono" style={{ tableLayout: "fixed" }}>
                  <thead className="bg-slate-900/80 text-slate-500 border-b border-slate-800 sticky top-0 z-10" style={{ height: "35px" }}>
                    <tr className="flex w-full items-center">
                      <th className="p-3 w-1/4">TIMESTAMP</th>
                      <th className="p-3 w-1/4">ORIGIN IP</th>
                      <th className="p-3 w-2/5">ENDPOINT</th>
                      <th className="p-3 w-1/12">LATENCY</th>
                      <th className="p-3 w-[40px]"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.slice(
                      Math.max(0, Math.floor(scrollTop / rowHeight) - 3),
                      Math.min(filteredLogs.length, Math.ceil((scrollTop + visibleHeight) / rowHeight) + 3)
                    ).map((log, sliceIdx) => {
                      const actualIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - 3) + sliceIdx;
                      const topOffset = 35 + actualIdx * rowHeight;
                      return (
                        <tr 
                          key={log.id} 
                          onClick={() => {
                            setSelectedLog(log);
                            setSelectedThreat(null);
                          }}
                          className={`cursor-pointer hover:bg-slate-900/30 transition-colors absolute left-0 right-0 flex items-center border-b border-slate-900/50 ${
                            selectedLog?.id === log.id ? "bg-slate-900/50" : ""
                          }`}
                          style={{ top: `${topOffset}px`, height: `${rowHeight}px` }}
                        >
                          <td className="p-3 w-1/4 text-slate-500 truncate">
                            {new Date(log.timestamp).toLocaleTimeString()}
                          </td>
                          <td className="p-3 w-1/4 font-semibold text-slate-400 truncate">{log.client_ip}</td>
                          <td className="p-3 w-2/5 text-slate-300 truncate">
                            <span className="text-blue-500 mr-2">{log.request_method}</span>
                            {log.request_path}
                          </td>
                          <td className="p-3 w-1/12 text-slate-400">
                            {log.latency_ms} ms
                          </td>
                          <td className="p-3 w-[40px] text-right">
                            <ChevronRight className="w-4 h-4 text-slate-600" />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Threat Signature Details / Inspection Container */}
      {(selectedThreat || selectedLog) && (
        <section className="glass rounded-xl p-5 border border-indigo-500/20 font-mono text-xs relative">
          
          {/* WebSocket Offline Warning Banner */}
          {wsStatus !== "connected" && (
            <div className="absolute top-2 right-44 bg-rose-950/70 border border-rose-500/30 text-rose-300 text-[10px] px-2.5 py-1 rounded font-bold flex items-center space-x-1 animate-pulse">
              <span>⚠️ CONNECTIONS INTERRUPTED: RETRYING GATEWAY STREAM</span>
            </div>
          )}

          <div className="flex justify-between items-start mb-4">
            <div>
              <h2 className="text-sm font-bold tracking-wider text-indigo-400 uppercase">
                {selectedThreat ? "Threat Node Details Inspection" : "Telemetry log Inspection"}
              </h2>
              <p className="text-[10px] text-slate-500 mt-0.5">ID: {selectedThreat ? selectedThreat.id : selectedLog?.id}</p>
            </div>
            <button 
              onClick={() => {
                setSelectedThreat(null);
                setSelectedLog(null);
              }}
              className="text-slate-400 hover:text-slate-100 text-xs px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg cursor-pointer transition font-bold"
            >
              CLOSE WINDOW
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="space-y-3">
              <div className="bg-slate-950/50 p-3.5 rounded-lg border border-slate-900">
                <span className="text-slate-500 font-bold text-[10px] tracking-wider block mb-2 uppercase">Core Context</span>
                {selectedThreat ? (
                  <div className="space-y-1.5 text-slate-300">
                    <p>Threat Type: <span className="font-semibold text-red-400">{selectedThreat.threat_category}</span></p>
                    <p>Confidence: <span className="font-semibold text-slate-200">{(selectedThreat.risk_score * 100).toFixed(0)}%</span></p>
                    <p>Risk Level: <span className="font-bold text-red-500">Tier {selectedThreat.risk_tier}</span></p>
                    <p>Captured: <span className="text-slate-400">{new Date(selectedThreat.timestamp).toLocaleString()}</span></p>
                  </div>
                ) : (
                  <div className="space-y-1.5 text-slate-300">
                    <p>Origin IP: <span className="font-semibold text-slate-200">{selectedLog?.client_ip}</span></p>
                    <p>Path: <span className="font-semibold text-slate-200">{selectedLog?.request_method} {selectedLog?.request_path}</span></p>
                    <p>Latency: <span className="font-semibold text-emerald-400">{selectedLog?.latency_ms} ms</span></p>
                    <p>Logged: <span className="text-slate-400">{new Date(selectedLog?.timestamp || "").toLocaleString()}</span></p>
                  </div>
                )}
              </div>

              {selectedThreat && (
                <div className="bg-slate-950/50 p-3.5 rounded-lg border border-slate-900">
                  <span className="text-slate-500 font-bold text-[10px] tracking-wider block mb-2 uppercase">Embedding Coordinates</span>
                  <div className="space-y-1.5 text-slate-400">
                    <p>Vector X: <span className="text-slate-300">{selectedThreat.x.toFixed(6)}</span></p>
                    <p>Vector Y: <span className="text-slate-300">{selectedThreat.y.toFixed(6)}</span></p>
                  </div>
                </div>
              )}
            </div>

            <div className="md:col-span-2 flex flex-col">
              <div className="bg-slate-950/50 p-3.5 rounded-lg border border-slate-900 flex-1 flex flex-col">
                <span className="text-slate-500 font-bold text-[10px] tracking-wider block mb-2 uppercase">
                  {selectedThreat ? "Adversarial Payload Input String" : "Operational Log Info"}
                </span>
                <pre className="flex-1 bg-slate-950 p-3 rounded border border-slate-900 text-[11px] font-mono leading-relaxed overflow-x-auto text-slate-300 whitespace-pre-wrap max-h-48">
                  {selectedThreat 
                    ? (selectedThreat.raw_payload || "[Empty / Truncated Payload Body]") 
                    : (selectedLog?.anomaly_reason || "[Empty / Truncated Log Details]")}
                </pre>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
