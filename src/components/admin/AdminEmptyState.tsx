interface AdminEmptyStateProps {
  title: string;
  description: string;
  status?: string;
}

export function AdminEmptyState({ title, description, status = '等待后续阶段接入' }: AdminEmptyStateProps) {
  return (
    <section className="rounded-md border border-dashed border-border-gold bg-bg-dark/35 px-5 py-10 text-center">
      <span className="inline-flex rounded border border-border-gold px-2 py-1 text-[10px] tracking-wider text-accent">
        {status}
      </span>
      <h3 className="mt-4 font-heading text-lg text-text-primary">{title}</h3>
      <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-text-muted">{description}</p>
    </section>
  );
}
