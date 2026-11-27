interface MetricCardProps {
  label: string;
  value: number;
  detail: string;
  tone?: 'default' | 'attention' | 'positive';
}

const toneClasses = {
  default: 'text-text-primary',
  attention: 'text-amber-300',
  positive: 'text-emerald-300',
};

export function MetricCard({ label, value, detail, tone = 'default' }: MetricCardProps) {
  return (
    <article className="rounded-md border border-border-gold bg-bg-dark/55 px-4 py-3">
      <p className="text-xs text-text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${toneClasses[tone]}`}>
        {value.toLocaleString('zh-CN')}
      </p>
      <p className="mt-1 text-[11px] leading-4 text-text-muted">{detail}</p>
    </article>
  );
}
