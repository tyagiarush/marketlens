import monetizationJson from '../data/monetization.config.json';

const adsenseEnvEnabled = import.meta.env.PUBLIC_ADSENSE_ENABLED === 'true';
const adsenseEnvPublisher = import.meta.env.PUBLIC_ADSENSE_PUBLISHER_ID || '';
const gaEnvId = import.meta.env.PUBLIC_GA_MEASUREMENT_ID || '';
const gscEnvToken = import.meta.env.PUBLIC_GSC_VERIFICATION || '';
const contactEmailEnv = (import.meta.env.PUBLIC_CONTACT_EMAIL || '').trim();

const showSampleEnv = import.meta.env.MARKETLENS_SHOW_SAMPLES;

export const SITE_CONFIG = {
  name: 'MarketLens',
  tagline: 'Markets, Explained Clearly.',
  description:
    'Free Indian stock market news, NSE & BSE updates, Nifty 50 and Sensex context, IPO news India, corporate financial filings, global market news, and investor guides.',
  locale: 'en_IN',
  language: 'en-IN',
  contactEmail: contactEmailEnv,
  location: 'India',
  showSampleContent: showSampleEnv !== 'false',
  navLinks: [
    { label: 'Home', href: '/' },
    { label: 'Latest News', href: '/latest' },
    { label: 'Indian Markets', href: '/category/indian-stock-market' },
    { label: 'Global Markets', href: '/category/global-stock-market' },
    { label: 'Companies', href: '/stocks' },
    { label: 'IPO', href: '/category/ipo-news' },
    { label: 'Business', href: '/category/business-news' },
    { label: 'Economy', href: '/category/economy' },
    { label: 'Learn', href: '/learn' },
  ],
  footerTrustLinks: [
    { label: 'About Us', href: '/about' },
    { label: 'Contact Us', href: '/contact' },
    { label: 'Privacy Policy', href: '/privacy-policy' },
    { label: 'Disclaimer', href: '/disclaimer' },
    { label: 'Editorial Policy', href: '/editorial-policy' },
    { label: 'Terms and Conditions', href: '/terms-and-conditions' },
  ],
  monetization: {
    adsense: {
      enabled: Boolean(
        (adsenseEnvEnabled || monetizationJson.adsense.enabled) &&
          (adsenseEnvPublisher || monetizationJson.adsense.publisherId)
      ),
      showPlaceholders: monetizationJson.adsense.showPlaceholders,
      publisherId: adsenseEnvPublisher || monetizationJson.adsense.publisherId,
      slots: monetizationJson.adsense.slots,
    },
    analytics: {
      gaMeasurementId: gaEnvId || monetizationJson.analytics.gaMeasurementId,
    },
    searchConsole: {
      verificationToken: gscEnvToken || monetizationJson.searchConsole.verificationToken,
    },
  },
} as const;
