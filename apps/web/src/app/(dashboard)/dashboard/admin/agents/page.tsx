import { requireAdminOrRedirect } from '@/lib/admin-guard';
import { InstanceAgentsAdmin } from '@/components/agents/instance-agents-admin';

/** Server component rendering the instance administration's AI agents section. */
export default async function AdminAgentsPage() {
  await requireAdminOrRedirect('/dashboard/admin/agents');

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl font-bold">AI Agents</h1>
        <p className="text-muted-foreground">Whether agents work on this instance, the limits they start from, and which agents people may connect.</p>
      </div>
      <InstanceAgentsAdmin />
    </div>
  );
}
