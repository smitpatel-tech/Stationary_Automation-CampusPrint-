import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileText, ArrowRight, Trash2, QrCode } from 'lucide-react';
import { api, type Order } from '../api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { EmptyState } from '../components/ui/EmptyState';
import { OrderCardSkeleton } from '../components/ui/Skeleton';
import { formatOrderDate } from '../utils/date';

interface OrderWithFiles extends Order {
  printer_name?: string | null;
  printer_display_name?: string | null;
  files?: Array<{ filename: string; page_count: number; color: string; copies: number }>;
}

type FilterTab = 'all' | 'draft' | 'ready' | 'done';

export default function MyOrdersScreen() {
  const navigate = useNavigate();

  const [orders, setOrders] = useState<OrderWithFiles[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [dismissedDrafts, setDismissedDrafts] = useState<Set<string>>(new Set());

  useEffect(() => {
    let mounted = true;
    api.get<{ orders: OrderWithFiles[] }>('/api/orders')
      .then((res) => {
        if (mounted) {
          setOrders(res.orders || []);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (mounted) {
          setError(e.message || 'Could not load orders');
          setLoading(false);
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  const filteredOrders = orders.filter((order) => {
    if (dismissedDrafts.has(order.id)) return false;

    const status = (order.status || '').toUpperCase();
    if (activeTab === 'draft') {
      return status === 'DRAFT' || status === 'AWAITING_PAYMENT';
    }
    if (activeTab === 'ready') {
      return status === 'READY';
    }
    if (activeTab === 'done') {
      return status === 'COLLECTED' || status === 'CANCELLED' || status === 'EXPIRED';
    }
    return true; // 'all'
  });

  const handleDeleteDraft = (orderId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    // Soft dismiss locally since backend doesn't support DELETE /api/orders
    setDismissedDrafts((prev) => new Set(prev).add(orderId));
  };

  const handleResumeDraft = (orderId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigate(`/options/${orderId}`);
  };

  const handleShowPickup = (order: OrderWithFiles, e: React.MouseEvent) => {
    e.stopPropagation();
    navigate(`/status/${order.id}`);
  };

  return (
    <div className="orders-screen-root">
      <header className="orders-page-header">
        <h1 className="orders-page-title font-heading">My orders</h1>

        {/* Filter chips (All, Draft, Ready, Done) */}
        <div className="orders-filter-chips" role="tablist" aria-label="Order filters">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all'}
            className={`orders-filter-chip ${activeTab === 'all' ? 'active' : ''}`}
            onClick={() => setActiveTab('all')}
          >
            All
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'draft'}
            className={`orders-filter-chip ${activeTab === 'draft' ? 'active' : ''}`}
            onClick={() => setActiveTab('draft')}
          >
            Draft
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ready'}
            className={`orders-filter-chip ${activeTab === 'ready' ? 'active' : ''}`}
            onClick={() => setActiveTab('ready')}
          >
            Ready
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'done'}
            className={`orders-filter-chip ${activeTab === 'done' ? 'active' : ''}`}
            onClick={() => setActiveTab('done')}
          >
            Done
          </button>
        </div>
      </header>

      {error && (
        <div className="ui-banner ui-banner-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="orders-skeleton-list">
          <OrderCardSkeleton />
          <OrderCardSkeleton />
          <OrderCardSkeleton />
        </div>
      ) : filteredOrders.length === 0 ? (
        <EmptyState
          icon={<FileText size={32} />}
          title="No orders found"
          description={
            activeTab === 'all'
              ? 'You have not placed any print orders yet.'
              : `No orders matching filter "${activeTab}".`
          }
          actionLabel="Start new order"
          onAction={() => navigate('/home')}
        />
      ) : (
        <div className="orders-cards-list">
          {filteredOrders.map((order) => {
            const isReady = order.status === 'READY';
            const isDraft = order.status === 'DRAFT' || order.status === 'AWAITING_PAYMENT';
            const fileName =
              order.files?.[0]?.filename || (order.token ? `Order ${order.token}` : 'Print Order');

            return (
              <Card
                key={order.id}
                interactive
                onClick={() => navigate(`/status/${order.id}`)}
                className="orders-card"
              >
                {/* Top line: Status Pill, Order #, Total Price */}
                <div className="orders-card-header">
                  <div className="orders-card-badge-wrap">
                    <StatusBadge status={order.status} />
                    {order.token && (
                      <span className="orders-token-num">Order {order.token}</span>
                    )}
                  </div>
                  <strong className="orders-card-price">
                    ₹{(+order.price).toFixed(2)}
                  </strong>
                </div>

                {/* Middle line: File name & metadata */}
                <div className="orders-card-body">
                  <h3 className="orders-card-filename">{fileName}</h3>
                  <p className="orders-card-meta">
                    <span>{formatOrderDate(order.created_at)}</span>
                    {order.printer_display_name && (
                      <span> · {order.printer_display_name}</span>
                    )}
                    {order.requires_color ? (
                      <span> · Colour</span>
                    ) : (
                      <span> · B&W</span>
                    )}
                  </p>
                </div>

                {/* Bottom Action buttons */}
                {isReady && order.token && (
                  <div className="orders-card-actions">
                    <Button
                      variant="primary"
                      fullWidth
                      size="sm"
                      onClick={(e) => handleShowPickup(order, e)}
                    >
                      Show pickup code
                    </Button>
                  </div>
                )}

                {isDraft && (
                  <div className="orders-card-actions orders-draft-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => handleDeleteDraft(order.id, e)}
                    >
                      Delete
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={(e) => handleResumeDraft(order.id, e)}
                    >
                      Resume
                    </Button>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
