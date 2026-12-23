// What a crawler reads before any script runs. The built index.html carries one head for every URL, so a page whose
// first-fetch canonical points at "/" is filed by Google as an alias of the sign-in page. Each public route gets its own
// title, description, canonical and heading here, and server.ts fills them into the shell it sends.
// Keep this list equal to PUBLIC in apps/frontend/src/components/RouteSeo.tsx and to public/sitemap.xml.

export const ORIGIN = 'https://burrow.woofi-developments.at';

export interface PageMeta {
    title: string;
    description: string;
    heading: string;
    intro: string;
}

/** Routes that show another public page's content and take its metadata, canonical included. */
export const SEO_ALIASES: Readonly<Record<string, string>> = { '/login': '/' };

export const PAGES: Readonly<Record<string, PageMeta>> = {
    '/': {
        title: 'burrow: Self-hosted File Drive That Sorts Your Files',
        description:
            'Open-source file drive for your own server. burrow sorts photos and files into folders you define, previews them in the browser and shares by link.',
        heading: 'burrow, a private file drive',
        intro: 'Your files, sorted while you sleep. Burrow files pictures into the folders you made, by what is in them, and keeps everything private on your own server.',
    },
    '/demo': {
        title: 'Try the burrow sorter: a demo with made-up scores',
        description:
            'A small simulation of how burrow sorts pictures: a confident match is filed, a doubtful one waits in Review, and every correction teaches it.',
        heading: 'Try the sorter',
        intro: 'Burrow files pictures into the folders you made, by what is in them. A confident match is filed, a doubtful one waits in Review, and every correction teaches it. This is a small simulation with made-up scores, so you can watch it decide.',
    },
    '/impressum': {
        title: 'Impressum | burrow',
        description:
            'Provider information (Impressum) for burrow, the private self-hosted file drive that sorts your pictures.',
        heading: 'Impressum',
        intro: 'Provider information for burrow, the private file drive.',
    },
    '/privacy': {
        title: 'Privacy policy | burrow',
        description:
            'How burrow handles personal data: what is stored, why, and the rights you have as a data subject.',
        heading: 'Privacy policy',
        intro: 'How burrow handles personal data: what is stored, why, and the rights you have as a data subject.',
    },
    '/terms': {
        title: 'Terms of use | burrow',
        description:
            'The terms of use for burrow, the private self-hosted file drive that sorts your pictures into folders.',
        heading: 'Terms of use',
        intro: 'The terms of use for burrow, the private self-hosted file drive.',
    },
};
