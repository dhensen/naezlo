import { Route, Routes } from 'react-router'

import { useApplyAppearance } from './appearance/hooks'
import { RequireAuth } from './auth/RequireAuth'
import { AppLayout } from './components/AppLayout'
import { AgentsPage } from './pages/AgentsPage'
import { ConsentPage } from './pages/ConsentPage'
import { HomePage } from './pages/HomePage'
import { ItemLinkPage } from './pages/ItemLinkPage'
import { ListPage } from './pages/ListPage'
import { LoginPage } from './pages/LoginPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { OrganizationPage } from './pages/OrganizationPage'
import { OrganizationSettingsPage } from './pages/OrganizationSettingsPage'
import { ProjectPage } from './pages/ProjectPage'

// The routes only; the router and the query client come from main.tsx (or from
// `renderApp` in tests). Every page except /login goes inside the guard.
// The consent screen of the OAuth flow is the one guarded page outside the layout. Pages of an
// organization go under /o/:orgSlug, where the layout shows the sidebar and
// `useCurrentOrganization()` gives the organization.
export function App() {
  useApplyAppearance()
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        {/* Without the layout: the consent screen asks one question and has no way elsewhere. */}
        <Route path="/oauth/consent" element={<ConsentPage />} />
        <Route path="/o/:orgSlug" element={<AppLayout />}>
          <Route index element={<OrganizationPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="settings" element={<OrganizationSettingsPage />} />
          <Route path="p/:projectId" element={<ProjectPage />} />
          <Route path="l/:listId" element={<ListPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route element={<AppLayout />}>
          <Route path="/" element={<HomePage />} />
          {/* The short link of an item: it goes on to the item's list page. */}
          <Route path="/i/:itemId" element={<ItemLinkPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
