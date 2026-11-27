import { Rss } from "lucide-react";

export default function WidgetPanel() {
  return (
    <div className="h-full flex flex-col items-center justify-center px-4 text-center">
      <Rss size={32} className="opacity-15 mb-2" />
      <p className="text-xs opacity-70">RSS Feed</p>
    </div>
  );
}
