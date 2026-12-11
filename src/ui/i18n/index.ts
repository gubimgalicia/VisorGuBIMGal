// The catalogues and runtime live in src/shared/i18n, so domain and infrastructure code can
// translate without depending on the UI layer. UI code keeps importing from here.
export * from '../../shared/i18n';
