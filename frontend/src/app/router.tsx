import { createBrowserRouter, Navigate } from 'react-router-dom';
import { AppLayout } from '../components/AppLayout';
import { HouseholdFrame } from '../components/HouseholdFrame';
import { Loading, PageFailed } from '../components/Status';
import { StartPage } from '../pages/StartPage';
import { TodayPage } from '../pages/TodayPage';
import { lazyPage } from './lazy';
import { takeEntryMarks } from '../lib/entry';

// The start and today are what people open first, so they are in the main chunk. Every other page
// is its own chunk, loaded on first use; the service worker precaches all of them, so the app works
// offline as before.
const page = {
  invite: lazyPage(() => import('../pages/InvitePage'), (m) => m.InvitePage),
  register: lazyPage(() => import('../pages/RegisterPage'), (m) => m.RegisterPage),
  forgotPassword: lazyPage(() => import('../pages/ForgotPasswordPage'), (m) => m.ForgotPasswordPage),
  profile: lazyPage(() => import('../pages/ProfilePage'), (m) => m.ProfilePage),
  admin: lazyPage(() => import('../pages/AdminPage'), (m) => m.AdminPage),
  household: lazyPage(() => import('../pages/GroupPage'), (m) => m.GroupPage),
  lists: lazyPage(() => import('../pages/ListsPage'), (m) => m.ListsPage),
  list: lazyPage(() => import('../pages/ListPage'), (m) => m.ListPage),
  task: lazyPage(() => import('../pages/TaskPage'), (m) => m.TaskPage),
  distribution: lazyPage(() => import('../pages/DistributionPage'), (m) => m.DistributionPage),
};

// Pages without the app's frame: one-time links (token in the fragment) and registration
const standalone = { HydrateFallback: Loading, errorElement: <PageFailed /> };

// Before the router reads the address: the marks of the app that opened this one (lib/entry.ts)
takeEntryMarks();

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
          {
            path: 'g/:groupId',
            element: <HouseholdFrame />,
            children: [
              // A household opens with what is due
              { index: true, element: <Navigate to="today" replace /> },
              { path: 'today', element: <TodayPage /> },
              { path: 'lists', lazy: page.lists },
              { path: 'lists/:listId', lazy: page.list },
              { path: 'tasks/new', lazy: page.task },
              { path: 'tasks/:taskId', lazy: page.task },
              { path: 'distribution', lazy: page.distribution },
              { path: 'household', lazy: page.household },
            ],
          },
          { path: '*', element: <Navigate to="/" replace /> },
        ],
      },
    ],
  },
]);
