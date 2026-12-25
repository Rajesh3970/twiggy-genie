import { Flame, ShieldAlert, Sparkles } from 'lucide-react';
import type { VegType } from '../types';

export function DietDot({ vegType, jain }: { vegType: VegType; jain?: boolean }) {
  const color =
    vegType === 'veg' ? 'border-emerald-600 text-emerald-600' : vegType === 'egg' ? 'border-amber-500 text-amber-500' : 'border-rose-600 text-rose-600';
  const fill =
    vegType === 'veg' ? 'bg-emerald-600' : vegType === 'egg' ? 'bg-amber-500' : 'bg-rose-600';

  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={`inline-flex h-4 w-4 items-center justify-center rounded-[3px] border-[1.5px] ${color}`}
        title={vegType}
      >
        <span className={`h-2 w-2 rounded-full ${fill}`} />
      </span>
      {jain && (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
          <Sparkles className="h-2.5 w-2.5" />
          Jain
        </span>
      )}
    </span>
  );
}

export function SpiceBadge({ level }: { level: number }) {
  if (level <= 0) return <span className="text-[11px] text-slate-400">No spice</span>;
  const tone =
    level >= 4 ? 'text-rose-600 bg-rose-50 ring-rose-200' : level >= 3 ? 'text-orange-600 bg-orange-50 ring-orange-200' : 'text-amber-600 bg-amber-50 ring-amber-200';
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${tone}`}>
      <Flame className="h-2.5 w-2.5" />
      {level}/5
    </span>
  );
}

export function AllergenBadge({ allergens }: { allergens: string[] }) {
  if (!allergens || allergens.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 ring-1 ring-amber-200">
      <ShieldAlert className="h-2.5 w-2.5" />
      {allergens.join(', ')}
    </span>
  );
}

export function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 text-sm leading-relaxed">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const isBullet = line.trim().startsWith('- ');
        const content = isBullet ? line.trim().slice(2) : line;
        const parts = content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        const rendered = parts.map((p, idx) => {
          if (p.startsWith('**') && p.endsWith('**')) {
            return (
              <strong key={idx} className="font-semibold text-slate-900">
                {p.slice(2, -2)}
              </strong>
            );
          }
          if (p.startsWith('`') && p.endsWith('`')) {
            return (
              <code key={idx} className="rounded bg-slate-100 px-1 py-0.5 text-xs font-mono text-slate-700">
                {p.slice(1, -1)}
              </code>
            );
          }
          return <span key={idx}>{p}</span>;
        });

        if (isBullet) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-orange-400" />
              <span>{rendered}</span>
            </div>
          );
        }
        return <p key={i}>{rendered}</p>;
      })}
    </div>
  );
}
