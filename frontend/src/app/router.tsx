import { createBrowserRouter, Navigate } from 'react-router-dom';
import { AppLayout } from '../components/AppLayout';
import { GroupFrame } from '../components/GroupFrame';
import { Loading, PageFailed } from '../components/Status';
import { StartPage } from '../pages/StartPage';
import { ExpensesPage } from '../pages/ExpensesPage';
import { lazyPage } from './lazy';
import { takeConnectRequest } from '../lib/connect';
import { takeEntryMarks } from '../lib/entry';

// The start and the expenses are what people open first, so they are in the main chunk. Every other page
// is its own chunk, loaded on first use; the service worker precaches all of them, so the app works
// offline as before.
const page = {
  invite: lazyPage(() => import('../pages/InvitePage'), (m) => m.InvitePage),
  register: lazyPage(() => import('../pages/RegisterPage'), (m) => m.RegisterPage),
  forgotPassword: lazyPage(() => import('../pages/ForgotPasswordPage'), (m) => m.ForgotPasswordPage),
  profile: lazyPage(() => import('../pages/ProfilePage'), (m) => m.ProfilePage),
  admin: lazyPage(() => import('../pages/AdminPage'), (m) => m.AdminPage),
  connect: lazyPage(() => import('../pages/ConnectPage'), (m) => m.ConnectPage),
  newExpense: lazyPage(() => import('../pages/ExpenseFormPage'), (m) => m.NewExpensePage),
  editEntry: lazyPage(() => import('../pages/ExpenseFormPage'), (m) => m.EditEntryPage),
  payment: lazyPage(() => import('../pages/PaymentPage'), (m) => m.PaymentPage),
  entry: lazyPage(() => import('../pages/EntryPage'), (m) => m.EntryPage),
  recurring: lazyPage(() => import('../pages/RecurringPage'), (m) => m.RecurringPage),
  newRecurring: lazyPage(() => import('../pages/RecurringFormPage'), (m) => m.NewRecurringPage),
  editRecurring: lazyPage(() => import('../pages/RecurringFormPage'), (m) => m.EditRecurringPage),
  balances: lazyPage(() => import('../pages/BalancesPage'), (m) => m.BalancesPage),
  history: lazyPage(() => import('../pages/HistoryPage'), (m) => m.HistoryPage),
  settings: lazyPage(() => import('../pages/GroupPage'), (m) => m.GroupPage),
  importing: lazyPage(() => import('../pages/ImportPage'), (m) => m.ImportPage),
};

// Pages without the app's frame: one-time links (token in the fragment) and registration
const standalone = { HydrateFallback: Loading, errorElement: <PageFailed /> };

// Before the router reads the address: the marks of the app that opened this one (lib/entry.ts)
takeEntryMarks();
// …and what the overview asks for when it wants to be connected (lib/connect.ts)
takeConnectRequest();

export const router = createBrowserRouter([
  { path: '/invite', lazy: page.invite, ...standalone },
  { path: '/register', lazy: page.register, ...standalone },
  { path: '/forgot-password', lazy: page.forgotPassword, ...standalone },
  {
    path: '/',
    element: <AppLayout />,
    HydrateFallback: Loading,
    children: [
      {
        // A page that fails to load shows inside the frame, with the navigation still there
        errorElement: <PageFailed />,
        children: [
          { index: true, element: <StartPage /> },
          { path: 'profile', lazy: page.profile },
          { path: 'admin', lazy: page.admin },
          { path: 'connect', lazy: page.connect },
          {
            path: 'g/:groupId',
            element: <GroupFrame />,
            children: [
              { index: true, element: <ExpensesPage /> },
              { path: 'new', lazy: page.newExpense },
              { path: 'pay', lazy: page.payment },
              { path: 'entries/:entryId', lazy: page.entry },
              { path: 'entries/:entryId/edit', lazy: page.editEntry },
              { path: 'recurring', lazy: page.recurring },
              { path: 'recurring/new', lazy: page.newRecurring },
              { path: 'recurring/:recurringId', lazy: page.editRecurring },
              { path: 'balances', lazy: page.balances },
              { path: 'history', lazy: page.history },
              { path: 'settings', lazy: page.settings },
              { path: 'import', lazy: page.importing },
            ],
          },
          { path: '*', element: <Navigate to="/" replace /> },
        ],
      },
    ],
  },
]);
