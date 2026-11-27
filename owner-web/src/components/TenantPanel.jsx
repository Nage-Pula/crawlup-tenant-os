import TenantBody, { TenantHeader, useTenantData } from './TenantBody.jsx';

// The tenant side panel of the wide Tenants screen.
export default function TenantPanel({ tenantId }) {
  const { data, tenancyQuery } = useTenantData(tenantId);
  const ty = tenancyQuery.data ? tenancyQuery.data.tenancy : null;
  return (
    <aside className="tenant-panel" aria-label="Tenant details">
      {data ? (
        <section className="tp-hero">
          <TenantHeader tenant={data.tenant} tenancy={ty} />
        </section>
      ) : null}
      <TenantBody key={tenantId} tenantId={tenantId} />
    </aside>
  );
}
