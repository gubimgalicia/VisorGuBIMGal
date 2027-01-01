import { createStore } from './createStore';
import { emptyExtensions, newGuid, type BcfProject, type BcfTopic } from '../viewer/bcf';
import { t } from '../i18n';

export const BCF_DEFAULT_TYPES = ['Issue', 'Clash', 'Request', 'Remark'] as const;
export const BCF_DEFAULT_STATUSES = ['Open', 'InProgress', 'Resolved', 'Closed'] as const;
export const BCF_DEFAULT_PRIORITIES = ['High', 'Normal', 'Low'] as const;

export function createInitialBcfProject(): BcfProject {
  return {
    version: '3.0',
    project: { projectId: newGuid(), name: t('bcf.defaultProjectName') },
    extensions: {
      ...emptyExtensions(),
      topicTypes: [...BCF_DEFAULT_TYPES],
      topicStatuses: [...BCF_DEFAULT_STATUSES],
      priorities: [...BCF_DEFAULT_PRIORITIES],
      users: ['guBIM']
    },
    topics: [],
    otherFiles: new Map()
  };
}

export interface BcfState {
  project: BcfProject;
  activeTopicGuid: string | null;
  /** The browser could not keep them as they are now for the next session. */
  notSaved: boolean;
}

function initialBcfState(): BcfState {
  return {
    project: createInitialBcfProject(),
    activeTopicGuid: null,
    notSaved: false
  };
}

/**
 * Framework-agnostic BCF project & topics store (P1).
 * Persists topics, comments, and viewpoint snapshots across reloads via IndexedDB.
 */
export function createBcfStore() {
  const store = createStore<BcfState>(initialBcfState);

  return {
    ...store,

    setProject(project: BcfProject, activeTopicGuid?: string | null): void {
      const nextGuid =
        activeTopicGuid !== undefined
          ? activeTopicGuid
          : project.topics[0]?.guid ?? null;
      store.setState({ project, activeTopicGuid: nextGuid });
    },

    updateProject(updater: (prev: BcfProject) => BcfProject): void {
      store.setState((prev) => {
        const nextProject = updater(prev.project);
        const stillExists =
          prev.activeTopicGuid !== null &&
          nextProject.topics.some((topic) => topic.guid === prev.activeTopicGuid);
        return {
          ...prev,
          project: nextProject,
          activeTopicGuid: stillExists ? prev.activeTopicGuid : nextProject.topics[0]?.guid ?? null
        };
      });
    },

    setActiveTopicGuid(activeTopicGuid: string | null): void {
      if (store.getState().activeTopicGuid === activeTopicGuid) return;
      store.setState({ activeTopicGuid });
    },

    addPendingTopic(incoming: BcfTopic): void {
      store.setState((prev) => ({
        ...prev,
        project: {
          ...prev.project,
          extensions: {
            ...prev.project.extensions,
            topicTypes: prev.project.extensions.topicTypes.includes(incoming.topicType)
              ? prev.project.extensions.topicTypes
              : [...prev.project.extensions.topicTypes, incoming.topicType]
          },
          topics: [
            ...prev.project.topics,
            { ...incoming, index: incoming.index ?? prev.project.topics.length + 1 }
          ]
        },
        activeTopicGuid: incoming.guid
      }));
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    },

    hydrate(project: BcfProject, activeTopicGuid: string | null): void {
      const validGuid =
        activeTopicGuid !== null && project.topics.some((topic) => topic.guid === activeTopicGuid)
          ? activeTopicGuid
          : project.topics[0]?.guid ?? null;
      store.setState({ project, activeTopicGuid: validGuid });
    }
  };
}

export type BcfStore = ReturnType<typeof createBcfStore>;

export const bcfStore = createBcfStore();
