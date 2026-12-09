import ColdTransactionReportWrapper from '@/components/features/transactions/cold-transaction-report-wrapper';
import { requirePagePermission } from '@/lib/server-permissions';
import { hasPermission } from '@/lib/permissions';

export const metadata = {
  title: 'Transaction Report (Cold Storage) | ERP',
};

export default async function ColdTransactionsReportPage() {
  const session = await requirePagePermission('reports');
  const permissions = {
    inwardEdit: hasPermission(session, 'inward', 'edit'),
    inwardDelete: hasPermission(session, 'inward', 'delete'),
    outwardEdit: hasPermission(session, 'outward', 'edit'),
    outwardDelete: hasPermission(session, 'outward', 'delete'),
  };

  return (
    <div className="space-y-6">
      <ColdTransactionReportWrapper permissions={permissions} />
    </div>
  );
}
