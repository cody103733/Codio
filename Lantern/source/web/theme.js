// Colors for the first moment, before the reader's settings are loaded: dark on a Windows PC, or else as the device is set.
document.documentElement.dataset.theme = /Windows/.test(navigator.userAgent) || matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light';
