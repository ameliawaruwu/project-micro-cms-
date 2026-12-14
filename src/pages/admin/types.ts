import { LucideIcon } from 'lucide-react';
import { User, Store, WithdrawalRequest, AdminPlatformStats, Order, BillingPlan, BillingSubscription } from '../../types';

export type AdminTab =
  | 'overview'
  | 'stores'
  | 'products'
  | 'communities'
  | 'community-members'
  | 'domain-requests'
  | 'withdrawals'
  | 'plans'
  | 'orders-shipping'
  | 'transactions'
  | 'settings'
  | 'users'
  | 'tickets'
  | 'my-tickets'
  | 'approvals'
  | 'audit-log'
  | 'analytics'
  | 'ai-assistant'
  | 'curation'
  | 'shopping-assistant'
  | 'portal';

export interface AdminNavItem {
  id: AdminTab;
  label: string;
  icon: LucideIcon;
  count?: number;
  badge?: number;
}

export interface PlanFormState {
  name: string;
  slug: string;
  tagline: string;
  priceMonthly: number;
  priceYearly: number;
  featuresText: string;
  sortOrder: number;
  isActive: boolean;
}
