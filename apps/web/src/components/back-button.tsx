import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { IconButton } from "@/components/ui/button";

interface BackButtonProperties {
  /** Destination of the back navigation. */
  href: string;
  /** Accessible label describing where the button goes (e.g. "Back to project"). */
  label: string;
}

/** Bordered ghost icon button linking back to a parent view. Shared by the editor and project sub-pages. */
export function BackButton({ href, label }: BackButtonProperties) {
  return (
    <IconButton asChild variant="outline" size="toolbar" label={label} icon={<ChevronLeft />}>
      <Link href={href} />
    </IconButton>
  );
}
