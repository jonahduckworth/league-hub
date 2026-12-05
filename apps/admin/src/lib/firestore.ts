"use client";

import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  type FirestoreError,
  where
} from "firebase/firestore";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AdminData,
  Announcement,
  AppUser,
  AuditLog,
  ChatMessage,
  ChatRoom,
  Hub,
  Invitation,
  League,
  NotificationEvent,
  Organization,
  Policy,
  ScheduleEvent,
  ScheduleSyncState,
  Team
} from "./types";
import { db, demoMode } from "./firebase";
import { demoData } from "./demo-data";
import { canAccessAdmin } from "./admin-access";
import { canEnterLeaguePortal, type LeaguePortalScope } from "./portal-brand";

type LoadState = {
  data: AdminData;
  loading: boolean;
  error?: string;
  selectedOrgId?: string;
  userScopeKey?: string;
};

type RestrictedFeed = "auditLogs" | "notificationEvents";

const emptyData: AdminData = {
  orgs: [],
  users: [],
  invitations: [],
  leagues: [],
  hubs: [],
  teams: [],
  announcements: [],
  policies: [],
  chatRooms: [],
  auditLogs: [],
  notificationEvents: [],
  scheduleEvents: []
};

type ChatMessageState = {
  messages: ChatMessage[];
  loading: boolean;
  error?: string;
};

const emptyChatMessageState: ChatMessageState = {
  messages: [],
  loading: false
};

export function useChatRoomMessages(orgId?: string, roomId?: string) {
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<ChatMessageState>(emptyChatMessageState);

  useEffect(() => {
    if (!orgId || !roomId) {
      setState(emptyChatMessageState);
      return undefined;
    }
    if (demoMode) {
      setState(emptyChatMessageState);
      return undefined;
    }
    if (!db) {
      setState({ messages: [], loading: false, error: "Firestore is not configured for the admin app." });
      return undefined;
    }

    setState((current) => ({ ...current, loading: true, error: undefined }));
    return onSnapshot(
      query(
        collection(db, "organizations", orgId, "chatRooms", roomId, "messages"),
        orderBy("createdAt"),
        limitToLast(100)
      ),
      (snapshot) => {
        setState({
          messages: snapshot.docs.map((item) => ({
            id: item.id,
            ...item.data(),
            deleted: item.data().deleted === true,
            readBy: Array.isArray(item.data().readBy) ? item.data().readBy : []
          })) as ChatMessage[],
          loading: false
        });
      },
      (caught) => {
        setState({
          messages: [],
          loading: false,
          error: `Messages could not be loaded: ${caught.message}`
        });
      }
    );
  }, [generation, orgId, roomId]);

  return {
    ...state,
    retry: useCallback(() => setGeneration((current) => current + 1), [])
  };
}

export async function sendChatRoomMessage({
  orgId,
  roomId,
  senderId,
  senderName,
  text
}: {
  orgId: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
}) {
  const message = text.trim();
  if (!message) throw new Error("Enter a message before sending.");
  if (message.length > 4000) throw new Error("Messages cannot exceed 4,000 characters.");
  if (demoMode) return;
  if (!db) throw new Error("Firestore is not configured for the admin app.");

  await addDoc(collection(db, "organizations", orgId, "chatRooms", roomId, "messages"), {
    chatRoomId: roomId,
    senderId,
    senderName,
    text: message,
    previewText: message,
    createdAt: serverTimestamp(),
    readBy: [senderId]
  });
}

function clearOrganizationScopedData(data: AdminData): AdminData {
  return {
    ...emptyData,
    orgs: data.orgs
  };
}

function clearRestrictedFeedData(data: AdminData, feed: RestrictedFeed): AdminData {
  if (feed === "auditLogs") {
    return { ...data, auditLogs: [] };
  }
  return { ...data, notificationEvents: [] };
}

export function useAdminData(user?: AppUser | null, portalScope?: LeaguePortalScope) {
  const fixedOrgId = portalScope?.orgId;
  const fixedBrandId = portalScope?.brandId;
  const currentUser = fixedOrgId && (!user || !canEnterLeaguePortal(user, fixedOrgId)) ? null : user;
  const canReadFullOrg = canAccessAdmin(currentUser);
  const currentUserId = currentUser?.id;
  const useDemoData = demoMode && !fixedOrgId;
  const userScopeKey = currentUser
    ? `${currentUser.id}:${currentUser.role}:${currentUser.orgId ?? ""}:${fixedOrgId ?? ""}`
    : undefined;
  const currentUserOrgId = currentUser ? fixedOrgId ?? currentUser.orgId ?? undefined : undefined;
  const currentUserRole = currentUser?.role;
  const [state, setState] = useState<LoadState>(() => ({
    data: useDemoData ? demoData : emptyData,
    loading: !useDemoData && Boolean(currentUser),
    selectedOrgId: currentUserOrgId,
    userScopeKey
  }));
  const structureRequestGeneration = useRef(0);
  const stateMatchesCurrentUser = state.userScopeKey === userScopeKey;
  const scopedData = stateMatchesCurrentUser
    ? state.data
    : useDemoData ? demoData : emptyData;

  const selection = !currentUser
    ? undefined
    : currentUserRole === "platformOwner" && !fixedOrgId
      ? (stateMatchesCurrentUser ? state.selectedOrgId : undefined) ?? currentUserOrgId ?? scopedData.orgs[0]?.id
      : currentUserOrgId;
  const selectedOrgId = fixedOrgId && !scopedData.orgs.some((organization) => organization.id === fixedOrgId)
    ? undefined
    : selection;
  const activeDataScope = useRef<{ orgId?: string; userScopeKey?: string }>({
    orgId: selectedOrgId,
    userScopeKey
  });

  useEffect(() => {
    activeDataScope.current = { orgId: selectedOrgId, userScopeKey };
  }, [selectedOrgId, userScopeKey]);

  useEffect(() => {
    if (state.userScopeKey === userScopeKey) return;
    structureRequestGeneration.current += 1;
    setState({
      data: useDemoData ? demoData : emptyData,
      loading: !useDemoData && Boolean(userScopeKey),
      selectedOrgId: currentUserOrgId,
      userScopeKey
    });
  }, [currentUserOrgId, state.userScopeKey, useDemoData, userScopeKey]);

  const setSelectedOrgId = useCallback((orgId: string) => {
    if (currentUserRole !== "platformOwner" || fixedOrgId) return;
    activeDataScope.current = { orgId, userScopeKey };
    structureRequestGeneration.current += 1;
    setState((current) => ({
      ...current,
      selectedOrgId: orgId,
      loading: !useDemoData,
      error: undefined,
      data: clearOrganizationScopedData(current.data)
    }));
  }, [currentUserRole, fixedOrgId, useDemoData, userScopeKey]);

  const isActiveDataScope = useCallback((orgId: string) => (
    activeDataScope.current.orgId === orgId &&
    activeDataScope.current.userScopeKey === userScopeKey
  ), [userScopeKey]);

  const reloadStructure = useCallback(async (orgId: string): Promise<boolean> => {
    if (!db) return false;
    const requestScope = activeDataScope.current;
    if (!requestScope.userScopeKey || requestScope.orgId !== orgId) return false;
    const requestGeneration = ++structureRequestGeneration.current;
    const requestIsCurrent = () => (
      requestGeneration === structureRequestGeneration.current &&
      activeDataScope.current.orgId === orgId &&
      activeDataScope.current.userScopeKey === requestScope.userScopeKey
    );
    try {
      const leagueSnap = await getDocs(query(collection(db, "organizations", orgId, "leagues"), orderBy("createdAt")));
      if (!requestIsCurrent()) return false;
      const leagues = leagueSnap.docs.map((item) => ({ id: item.id, ...item.data() })) as League[];
      const hubs: Hub[] = [];
      const teams: Team[] = [];

      for (const league of leagues) {
        const hubSnap = await getDocs(query(collection(db, "organizations", orgId, "leagues", league.id, "hubs"), orderBy("createdAt")));
        if (!requestIsCurrent()) return false;
        const leagueHubs = hubSnap.docs.map((item) => ({ id: item.id, ...item.data() })) as Hub[];
        hubs.push(...leagueHubs);
        for (const hub of leagueHubs) {
          const teamSnap = await getDocs(query(
            collection(db, "organizations", orgId, "leagues", league.id, "hubs", hub.id, "teams"),
            orderBy("createdAt")
          ));
          if (!requestIsCurrent()) return false;
          teams.push(...teamSnap.docs.map((item) => ({ id: item.id, ...item.data() })) as Team[]);
        }
      }

      if (!requestIsCurrent()) return false;
      setState((current) => ({
        ...current,
        data: { ...current.data, leagues, hubs, teams }
      }));
      return true;
    } catch (error) {
      if (!requestIsCurrent()) return false;
      throw error;
    }
  }, []);

  useEffect(() => {
    if (useDemoData) return undefined;
    if (!db || !userScopeKey) {
      return undefined;
    }

    let active = true;
    const unsubscribers: Array<() => void> = [];
    const scopeState = (current: LoadState): LoadState => current.userScopeKey === userScopeKey
      ? current
      : {
          data: emptyData,
          loading: true,
          selectedOrgId: currentUserOrgId,
          userScopeKey
        };
    setState((current) => ({ ...scopeState(current), loading: true, error: undefined }));

    if (currentUserRole === "platformOwner" && !fixedOrgId) {
      unsubscribers.push(onSnapshot(collection(db, "organizations"), (snap) => {
        if (!active) return;
        const orgs = snap.docs.map((item) => ({ id: item.id, ...item.data() })) as Organization[];
        setState((current) => {
          const scoped = scopeState(current);
          const nextSelectedOrgId = scoped.selectedOrgId ?? currentUserOrgId ?? orgs[0]?.id;
          return {
            ...scoped,
            selectedOrgId: nextSelectedOrgId,
            loading: orgs.length > 0 ? scoped.loading : false,
            data: {
              ...scoped.data,
              orgs,
              selectedOrg: orgs.find((org) => org.id === nextSelectedOrgId)
            }
          };
        });
      }, (error) => {
        if (!active) return;
        setState((current) => ({ ...scopeState(current), error: error.message, loading: false }));
      }));
    } else if (currentUserOrgId) {
      unsubscribers.push(onSnapshot(doc(db, "organizations", currentUserOrgId), (snap) => {
        if (!active) return;
        const candidate = snap.exists() ? { ...snap.data(), id: snap.id } as Organization : undefined;
        const org = fixedBrandId && candidate?.portalBrand !== fixedBrandId ? undefined : candidate;
        setState((current) => {
          const scoped = scopeState(current);
          return {
            ...scoped,
            selectedOrgId: currentUserOrgId,
            loading: org && (!fixedOrgId || canReadFullOrg) ? scoped.loading : false,
            data: {
              ...(fixedOrgId && !org ? emptyData : scoped.data),
              orgs: org ? [org] : [],
              selectedOrg: org
            }
          };
        });
      }, (error) => {
        if (!active) return;
        setState((current) => ({ ...scopeState(current), error: error.message, loading: false }));
      }));
    }

    return () => {
      active = false;
      structureRequestGeneration.current += 1;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [canReadFullOrg, currentUserOrgId, currentUserRole, fixedBrandId, fixedOrgId, useDemoData, userScopeKey]);

  useEffect(() => {
    if (useDemoData) return undefined;
    if (!db || !selectedOrgId || !userScopeKey || !currentUserId || (fixedOrgId && !canReadFullOrg)) {
      return undefined;
    }

    let active = true;
    const requiredSnapshotError = (label: string) => (error: FirestoreError) => {
      if (!active) return;
      setState((current) => ({ ...current, error: `${label}: ${error.message}`, loading: false }));
    };

    const restrictedSnapshotError = (feed: RestrictedFeed, label: string) => (error: FirestoreError) => {
      if (!active) return;
      if (error.code === "permission-denied") {
        setState((current) => ({ ...current, data: clearRestrictedFeedData(current.data, feed) }));
        return;
      }
      requiredSnapshotError(label)(error);
    };

    // Never request other members' DM metadata or message previews.
    const chatRoomFeeds: Record<"shared" | "direct", ChatRoom[]> = { shared: [], direct: [] };
    const updateChatRooms = (feed: "shared" | "direct", rooms: ChatRoom[]) => {
      if (!active) return;
      chatRoomFeeds[feed] = rooms;
      const chatRooms = [...chatRoomFeeds.shared, ...chatRoomFeeds.direct];
      setState((current) => ({
        ...current,
        data: { ...current.data, chatRooms }
      }));
    };

    const unsubscribers = [
      onSnapshot(query(collection(db, "users"), where("orgId", "==", selectedOrgId)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: { ...current.data, users: snap.docs.map((item) => ({ id: item.id, ...item.data() })) as AppUser[] }
        }));
      }, requiredSnapshotError("Users")),
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "invitations"), orderBy("createdAt", "desc")), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: { ...current.data, invitations: snap.docs.map((item) => ({ id: item.id, ...item.data() })) as Invitation[] }
        }));
      }, requiredSnapshotError("Invitations")),
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "announcements"), orderBy("createdAt", "desc"), limit(100)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: {
            ...current.data,
            announcements: snap.docs.flatMap((item) => {
              const announcement = { id: item.id, ...item.data() } as Announcement;
              return announcement.scope === "league" || announcement.scope === "hub" || announcement.scope === "team"
                ? [announcement]
                : [];
            })
          }
        }));
      }, requiredSnapshotError("Announcements")),
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "policies"), orderBy("updatedAt", "desc"), limit(100)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: { ...current.data, policies: snap.docs.map((item) => ({ id: item.id, ...item.data() })) as Policy[] }
        }));
      }, requiredSnapshotError("Policies")),
      onSnapshot(query(
        collection(db, "organizations", selectedOrgId, "chatRooms"),
        where("orgId", "==", selectedOrgId),
        where("isArchived", "==", false),
        where("type", "in", ["league", "event"])
      ), (snap) => {
        updateChatRooms("shared", snap.docs.map((item) => ({ id: item.id, ...item.data() })) as ChatRoom[]);
      }, requiredSnapshotError("Chat rooms")),
      onSnapshot(query(
        collection(db, "organizations", selectedOrgId, "chatRooms"),
        where("orgId", "==", selectedOrgId),
        where("isArchived", "==", false),
        where("type", "==", "direct"),
        where("participants", "array-contains", currentUserId)
      ), (snap) => {
        updateChatRooms("direct", snap.docs.map((item) => ({ id: item.id, ...item.data() })) as ChatRoom[]);
      }, requiredSnapshotError("Chat rooms")),
      // Keep enough history for prior-season results without dropping the
      // newest schedule after multiple seasons accumulate.
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "scheduleEvents"), orderBy("startsAt"), limitToLast(2000)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: {
            ...current.data,
            scheduleEvents: snap.docs
              .map((item) => ({ id: item.id, ...item.data() }) as ScheduleEvent)
              .filter((event) => event.isActive !== false)
          }
        }));
      }, requiredSnapshotError("Schedule events")),
      onSnapshot(doc(db, "organizations", selectedOrgId, "scheduleSync", "state"), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: {
            ...current.data,
            scheduleSync: snap.exists() ? snap.data() as ScheduleSyncState : undefined
          }
        }));
      }, requiredSnapshotError("Schedule sync")),
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "auditLogs"), orderBy("createdAt", "desc"), limit(100)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: { ...current.data, auditLogs: snap.docs.map((item) => ({ id: item.id, ...item.data() })) as AuditLog[] }
        }));
      }, restrictedSnapshotError("auditLogs", "Audit logs")),
      onSnapshot(query(collection(db, "organizations", selectedOrgId, "notificationEvents"), orderBy("createdAt", "desc"), limit(100)), (snap) => {
        if (!active) return;
        setState((current) => ({
          ...current,
          data: { ...current.data, notificationEvents: snap.docs.map((item) => ({ id: item.id, ...item.data() })) as NotificationEvent[] }
        }));
      }, restrictedSnapshotError("notificationEvents", "Notification events"))
    ];

    reloadStructure(selectedOrgId)
      .then((committed) => {
        if (!active || !committed) return;
        setState((current) => ({ ...current, loading: false }));
      })
      .catch((error: Error) => {
        if (!active) return;
        setState((current) => ({ ...current, error: error.message, loading: false }));
      });

    return () => {
      active = false;
      structureRequestGeneration.current += 1;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [canReadFullOrg, currentUserId, fixedOrgId, reloadStructure, selectedOrgId, useDemoData, userScopeKey]);

  const data = useMemo(() => {
    const source = state.userScopeKey === userScopeKey
      ? state.data
      : useDemoData ? demoData : emptyData;
    const selectedOrg = source.orgs.find((org) => org.id === selectedOrgId) ?? source.selectedOrg;
    const chatRooms = source.chatRooms.filter((room) =>
      room.type !== "direct" || room.participants.includes(currentUserId ?? "")
    );
    return { ...source, selectedOrg, chatRooms };
  }, [currentUserId, selectedOrgId, state.data, state.userScopeKey, useDemoData, userScopeKey]);

  return {
    data,
    loading: !useDemoData && Boolean(currentUser) && Boolean(db)
      ? state.userScopeKey === userScopeKey ? state.loading : true
      : false,
    error: state.userScopeKey === userScopeKey ? state.error : undefined,
    selectedOrgId,
    setSelectedOrgId,
    reloadStructure,
    isActiveDataScope
  };
}
