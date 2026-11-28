import Link from 'next/link';
import { PageHeader } from '@/components/Section';
import WorkflowCanvas from '@/components/canvas/WorkflowCanvas';

export const metadata = { title: 'Workflow Canvas' };

export default function CanvasPage() {
  return (
    <>
      <PageHeader
        title="Workflow Canvas"
        subtitle="Build a workflow from steps: fetch data, parse it, then map, filter or loop over it. The server checks the graph as you edit."
      />
      <div style={{ marginBottom: 12 }}>
        <Link href="/workflows" className="small">
          ← Back to Workflows
        </Link>
      </div>
      <WorkflowCanvas />
    </>
  );
}
