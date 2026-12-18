import Link from "next/link";
import {
  BarChart3,
  Database,
  Globe2,
  Satellite,
  ShieldAlert,
} from "lucide-react";

interface AppHeaderProps {
  active: "radar" | "hpc";
  status: string;
  timestamp?: string;
}

export default function AppHeader({ active, status, timestamp }: AppHeaderProps) {
  return (
    <header className="app-topbar">
      <Link href="/radar" className="app-brand" aria-label="OURE Earth monitor home">
        <span className="app-brand-mark">
          <Globe2 className="h-5 w-5" />
        </span>
        <span>
          <span className="block text-base font-bold tracking-wide">OURE</span>
          <span className="block text-[11px] text-slate-300">Earth orbit monitor</span>
        </span>
      </Link>

      <nav className="app-nav" aria-label="Main navigation">
        <Link
          className="app-nav-link"
          aria-current={active === "radar" ? "page" : undefined}
          href="/radar#visualization"
        >
          <Satellite className="h-4 w-4" />
          Earth &amp; satellites
        </Link>
        {/* <Link className="app-nav-link" href="/radar#tle-data">
          <Database className="h-4 w-4" />
          TLE data
        </Link> */}
        {/* <Link className="app-nav-link" href="/radar#screening-results">
          <ShieldAlert className="h-4 w-4" />
          Collision detection
        </Link> */}
        <Link
          className="app-nav-link"
          aria-current={active === "hpc" ? "page" : undefined}
          href="/hpc"
        >
          <BarChart3 className="h-4 w-4" />
          HPC results
        </Link>
      </nav>

      <div className="hidden items-center gap-3 text-xs md:flex">
        <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-slate-100">
          <span className="app-status-dot" />
          {status}
        </span>
        {timestamp && <span className="font-mono text-slate-300">{timestamp}</span>}
      </div>
    </header>
  );
}
