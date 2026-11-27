import { useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell.jsx';
import Icon from '../components/Icon.jsx';
import TenantBody, { TenantHeader, useTenantData } from '../components/TenantBody.jsx';

// One tenant on a phone or tablet. On a wide screen the same content is the side panel of the Tenants screen.
export default function Tenant() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, tenancyQuery } = useTenantData(id);
  const ty = tenancyQuery.data ? tenancyQuery.data.tenancy : null;

  return (
    <AppShell nav={false}>
      <div className="tenant-page">
        <section className="auth-hero left tenant-hero" aria-label="Tenant">
          <div className="top-row">
            <button type="button" className="icon-btn glass" aria-label="Back" onClick={() => (window.history.state && window.history.state.idx > 0 ? navigate(-1) : navigate('/tenants'))}>
              <Icon name="chevronLeft" />
            </button>
          </div>
          {data ? (
            <div className="row" style={{ gap: 14 }}>
              <TenantHeader tenant={data.tenant} tenancy={ty} level={1} />
            </div>
          ) : <h1 style={{ fontSize: 24 }}>Tenant</h1>}
        </section>
        <div className="body">
          <TenantBody key={id} tenantId={id} />
        </div>
      </div>
    </AppShell>
  );
}
