import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/platform-admin";
import { AdminSections } from "@/components/admin/admin-sections";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (await requirePlatformAdmin() instanceof Response) notFound();
  return (
    <div className="page-shell flex min-h-0 min-w-0 flex-1 flex-col">
      <AdminSections />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
