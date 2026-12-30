import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UpdateNotice } from './components/UpdateNotice.tsx';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';

import { App } from './App.tsx';
import { SkipLink } from './components/SkipLink.tsx';
import { ToastProvider } from './components/ui.tsx';
import { AuthProvider } from './lib/auth.tsx';
import { EventsProvider } from './lib/events.tsx';
import { UploadsProvider } from './lib/uploads.tsx';
import './styles.css';

const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
});

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing');

// Only in a built app: under the dev server a worker would serve yesterday's files.
if (import.meta.env.PROD && 'serviceWorker' in navigator)
    window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'));

createRoot(root).render(
    <StrictMode>
        <QueryClientProvider client={client}>
            <SkipLink />
            <BrowserRouter>
                <ToastProvider>
                    <AuthProvider>
                        <EventsProvider>
                            <UploadsProvider>
                                <App />
                                <UpdateNotice />
                            </UploadsProvider>
                        </EventsProvider>
                    </AuthProvider>
                </ToastProvider>
            </BrowserRouter>
        </QueryClientProvider>
    </StrictMode>,
);
