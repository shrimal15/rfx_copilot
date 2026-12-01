import { Clock } from 'lucide-react';

interface ComingNextPageProps {
  title: string;
  description: string;
}

export function ComingNextPage({ title, description }: ComingNextPageProps) {
  return (
    <div className="bg-white border border-slate-200 rounded-md p-10 max-w-xl">
      <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
        <Clock className="w-3.5 h-3.5" />
        <span>Coming next</span>
      </div>
      <h1 className="text-lg font-semibold text-slate-900 mt-2">{title}</h1>
      <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
        {description}
      </p>
    </div>
  );
}
