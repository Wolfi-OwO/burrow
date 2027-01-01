import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';

import { Footer } from './components/Footer.tsx';
import { RouteSeo } from './components/RouteSeo.tsx';
import { Shell } from './components/Shell.tsx';
import { Spinner } from './components/ui.tsx';
import { useAuth } from './lib/auth.tsx';
import { AdminPage } from './pages/AdminPage.tsx';
import { DemoPage } from './pages/DemoPage.tsx';
import { DrivePage } from './pages/DrivePage.tsx';
import { DuplicatesPage } from './pages/DuplicatesPage.tsx';
import { GatePage } from './pages/GatePage.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { OAuthCallbackPage } from './pages/OAuthCallbackPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { SharePage } from './pages/SharePage.tsx';
import { SharesPage } from './pages/SharesPage.tsx';
import { ChatPage } from './pages/ChatPage.tsx';
import { ReviewPage } from './pages/ReviewPage.tsx';
import { SearchPage } from './pages/SearchPage.tsx';

export function App(): ReactNode {
    return (
        <>
            <RouteSeo />
            <Routes>
                {/* Public: the Impressum has to be reachable without signing in, and must not wait for the session check. */}
                <Route path="/impressum" element={<LegalPage doc="impressum" />} />
                <Route path="/privacy" element={<LegalPage doc="privacy" />} />
                <Route path="/terms" element={<LegalPage doc="terms" />} />
                <Route path="/demo" element={<DemoPage />} />
                <Route path="*" element={<Session />} />
            </Routes>
            <Footer />
        </>
    );
}

/** The pages inside <Shell />, the private drive. Kept in step with the routes below by tests/known-routes.test.ts. */
const PRIVATE_PATHS = [
    '/search',
    '/review',
    '/assistant',
    '/duplicates',
    '/shared',
    '/profile',
    '/admin',
];

/* `Navigate` draws nothing until the sign-in page is there. Without a screen of height around it the
   footer is painted at the top for that moment and jumps down again. */
const toSignIn = (
    <div style={{ minHeight: '100dvh' }}>
        <Navigate to="/login" replace />
    </div>
);

/** Everything that needs to know whether someone is signed in. */
function Session(): ReactNode {
    const { user } = useAuth();
    if (user === undefined) {
        // A full screen tall, or the footer is drawn right under this line and then jumps away.
        return (
            <p className="muted" style={{ padding: 32, minHeight: '100dvh' }}>
                <Spinner /> Opening the burrow
            </p>
        );
    }
    return (
        <Routes>
            <Route path="/oauth/callback" element={<OAuthCallbackPage />} />
            <Route path="/s/:token" element={<SharePage />} />
            <Route path="/login" element={user ? <Navigate to="/" replace /> : <GatePage />} />
            {user ? (
                <Route element={<Shell />}>
                    <Route index element={<DrivePage />} />
                    <Route path="search" element={<SearchPage />} />
                    <Route path="review" element={<ReviewPage />} />
                    <Route path="assistant" element={<ChatPage />} />
                    <Route path="duplicates" element={<DuplicatesPage />} />
                    <Route path="shared" element={<SharesPage />} />
                    <Route path="profile" element={<ProfilePage />} />
                    <Route
                        path="admin"
                        element={user?.role === 'admin' ? <AdminPage /> : <NotFoundPage inShell />}
                    />
                </Route>
            ) : null}
            {/* A signed-out visitor who opens a private page (a bookmarked /search) is sent to sign in; an address
                that is no page at all says so, for both. */}
            {/* The root is a page too: a signed-out visitor lands on sign-in, not on "page not found". */}
            {user ? null : <Route path="/" element={toSignIn} />}
            {user
                ? null
                : PRIVATE_PATHS.map((path) => <Route key={path} path={path} element={toSignIn} />)}
            <Route path="*" element={<NotFoundPage />} />
        </Routes>
    );
}
