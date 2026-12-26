import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';

import { App } from '../application/client/src/App.tsx';
import { ToastProvider } from '../application/client/src/components/ui.tsx';
import { EventsProvider } from '../application/client/src/lib/events.tsx';
import { UploadsProvider } from '../application/client/src/lib/uploads.tsx';
import { AuthProvider } from '../application/client/src/lib/auth.tsx';
import '../application/client/src/styles.css';
import { installMockApi } from './mock-api.ts';

installMockApi();

const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
});

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing');

createRoot(root).render(
    <StrictMode>
        <QueryClientProvider client={client}>
            <HashRouter>
                <ToastProvider>
                    <AuthProvider>
                        <EventsProvider>
                            <UploadsProvider>
                                <App />
                            </UploadsProvider>
                        </EventsProvider>
                    </AuthProvider>
                </ToastProvider>
            </HashRouter>
        </QueryClientProvider>
    </StrictMode>,
);
