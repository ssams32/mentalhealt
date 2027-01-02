import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Bell, CheckCheck, X, Clock, ExternalLink } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { Page } from '../../types';

interface NotificationItem {
    id: string;
    recipientUserId: string;
    type: string;
    relatedEntityType: string;
    relatedEntityId: string;
    safeTitle: string;
    safeMessage: string;
    priority: 'NORMAL' | 'PRIORITY_REVIEW' | 'IMMEDIATE_REVIEW';
    isRead: boolean;
    readAt?: string;
    createdAt: string;
}

interface NotificationBellProps {
    onNavigate?: (page: Page) => void;
    onNavigateToReferral?: (referralId: string) => void;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({ onNavigate, onNavigateToReferral }) => {
    const [unreadCount, setUnreadCount] = useState<number>(0);
    const [isOpen, setIsOpen] = useState<boolean>(false);
    const [notifications, setNotifications] = useState<NotificationItem[]>([]);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const popoverRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});

    const updatePosition = useCallback(() => {
        if (!buttonRef.current) return;
        const rect = buttonRef.current.getBoundingClientRect();
        const isMobile = window.innerWidth < 640;
        const width = Math.min(window.innerWidth - 24, 380);

        let top = rect.bottom + 8;
        let left = rect.left;

        if (isMobile) {
            left = Math.max(12, (window.innerWidth - width) / 2);
        } else {
            if (left + width > window.innerWidth - 12) {
                left = window.innerWidth - width - 12;
            }
            if (left < 12) {
                left = 12;
            }
        }

        const maxH = Math.min(window.innerHeight * 0.7, 500);
        if (top + maxH > window.innerHeight - 12) {
            top = Math.max(12, rect.top - maxH - 8);
        }

        setPopoverStyle({
            position: 'fixed',
            top: `${top}px`,
            left: `${left}px`,
            width: `${width}px`,
            maxWidth: 'min(calc(100vw - 24px), 380px)',
            zIndex: 9999,
        });
    }, []);

    const fetchUnreadCount = useCallback(async () => {
        try {
            const res = await apiClient.getUnreadNotificationCount();
            if (res && typeof res.unreadCount === 'number') {
                setUnreadCount(res.unreadCount);
            }
        } catch {}
    }, []);

    useEffect(() => {
        fetchUnreadCount();
        const intervalId = setInterval(fetchUnreadCount, 30000);
        return () => clearInterval(intervalId);
    }, [fetchUnreadCount]);

    const fetchNotifications = useCallback(async () => {
        setIsLoading(true);
        try {
            const res = await apiClient.getInternalNotifications({ limit: 30, includeRead: true });
            if (res && Array.isArray(res.notifications)) {
                setNotifications(res.notifications);
            }
        } catch (err) {
            console.error('Failed to fetch notifications:', err);
        } finally {
            setIsLoading(false);
        }
    }, []);

    const toggleOpen = () => {
        if (!isOpen) {
            fetchNotifications();
            updatePosition();
            setIsOpen(true);
        } else {
            setIsOpen(false);
        }
    };

    useEffect(() => {
        if (!isOpen) return;

        updatePosition();

        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                popoverRef.current &&
                !popoverRef.current.contains(target) &&
                buttonRef.current &&
                !buttonRef.current.contains(target)
            ) {
                setIsOpen(false);
            }
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setIsOpen(false);
            }
        };

        const handleResize = () => updatePosition();
        const handleScroll = () => updatePosition();

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        window.addEventListener('resize', handleResize);
        window.addEventListener('scroll', handleScroll, true);

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('resize', handleResize);
            window.removeEventListener('scroll', handleScroll, true);
        };
    }, [isOpen, updatePosition]);

    const handleMarkAsRead = async (item: NotificationItem) => {
        try {
            await apiClient.markNotificationAsRead(item.id);
            setNotifications(prev => prev.map(n => n.id === item.id ? { ...n, isRead: true } : n));
            setUnreadCount(prev => Math.max(0, prev - 1));
            setIsOpen(false);

            if (item.type?.startsWith('SURVEY_') || item.type?.startsWith('survey_') || item.relatedEntityType === 'survey') {
                if (onNavigate) {
                    onNavigate('surveyManagement');
                }
            } else if (item.relatedEntityType === 'pendingReferral') {
                if (onNavigate) {
                    onNavigate('home');
                }
            } else if (item.relatedEntityType === 'referral' && item.relatedEntityId) {
                if (onNavigateToReferral) {
                    onNavigateToReferral(item.relatedEntityId);
                } else if (onNavigate) {
                    onNavigate('referrals');
                }
            }
        } catch (err) {
            console.error('Failed to mark notification read:', err);
        }
    };

    const handleMarkAllAsRead = async () => {
        try {
            await apiClient.markAllNotificationsAsRead();
            setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
            setUnreadCount(0);
        } catch (err) {
            console.error('Failed to mark all notifications read:', err);
        }
    };

    const handleDismiss = async (e: React.MouseEvent, id: string) => {
        e.stopPropagation();
        try {
            await apiClient.dismissNotification(id);
            setNotifications(prev => prev.filter(n => n.id !== id));
            fetchUnreadCount();
        } catch (err) {
            console.error('Failed to dismiss notification:', err);
        }
    };

    const formatRelativeTime = (iso: string) => {
        if (!iso) return '-';
        const diffMs = Date.now() - new Date(iso).getTime();
        const diffSec = Math.floor(diffMs / 1000);
        const diffMin = Math.floor(diffSec / 60);
        const diffHour = Math.floor(diffMin / 60);
        const diffDay = Math.floor(diffHour / 24);

        if (diffSec < 60) return '방금 전';
        if (diffMin < 60) return `${diffMin}분 전`;
        if (diffHour < 24) return `${diffHour}시간 전`;
        return `${diffDay}일 전`;
    };

    const getPriorityBadge = (priority: string) => {
        switch (priority) {
            case 'IMMEDIATE_REVIEW':
                return <span className="px-2 py-1 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">긴급검토</span>;
            case 'PRIORITY_REVIEW':
                return <span className="px-2 py-1 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">우선검토</span>;
            default:
                return <span className="px-2 py-1 rounded text-[10px] font-medium bg-slate-100 text-slate-600">일반검토</span>;
        }
    };

    return (
        <div className="relative inline-block">
            <button
                ref={buttonRef}
                type="button"
                onClick={toggleOpen}
                className="relative p-2 rounded text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                title="사내 알림함"
                aria-label="사내 알림"
            >
                <Bell size={16} />
                {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded bg-teal-700 px-1 text-[10px] font-semibold text-white ring-2 ring-white tabular-nums">
                        {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                )}
            </button>

            {isOpen && (
                <div
                    ref={popoverRef}
                    style={popoverStyle}
                    className="rounded-lg bg-white shadow-md border border-slate-200 py-2"
                >
                    <div className="flex items-center justify-between px-4 py-2 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm text-slate-900">사내 알림</span>
                            {unreadCount > 0 && (
                                <span className="bg-teal-50 text-teal-800 text-xs font-semibold px-2 py-1 rounded tabular-nums">
                                    {unreadCount}건 미확인
                                </span>
                            )}
                        </div>
                        {unreadCount > 0 && (
                            <button
                                onClick={handleMarkAllAsRead}
                                className="text-xs font-semibold text-teal-700 hover:text-teal-900 flex items-center gap-1 hover:underline transition-colors"
                            >
                                <CheckCheck size={14} />
                                모두 읽음
                            </button>
                        )}
                    </div>

                    <div className="max-h-[70vh] overflow-y-auto divide-y divide-slate-100">
                        {isLoading ? (
                            <div className="py-8 text-center text-slate-500 text-xs">
                                <div className="inline-block animate-spin rounded h-5 w-5 border-2 border-teal-700 border-t-transparent mb-2"></div>
                                <p>알림을 불러오는 중...</p>
                            </div>
                        ) : notifications.length === 0 ? (
                            <div className="py-8 text-center text-slate-500 text-xs">
                                <Bell size={20} className="mx-auto mb-2" />
                                <p>새로운 알림이 없습니다.</p>
                            </div>
                        ) : (
                            notifications.map(item => (
                                <div
                                    key={item.id}
                                    onClick={() => handleMarkAsRead(item)}
                                    className={`px-4 py-3 cursor-pointer transition-colors relative group flex items-start justify-between gap-3 ${
                                        item.isRead ? 'bg-white hover:bg-slate-50' : 'bg-teal-50/40 hover:bg-teal-50/70'
                                    }`}
                                >
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 mb-1">
                                            {getPriorityBadge(item.priority)}
                                            <span className={`text-xs truncate ${item.isRead ? 'font-medium text-slate-700' : 'font-semibold text-slate-900'}`}>
                                                {item.safeTitle}
                                            </span>
                                            {!item.isRead && (
                                                <span className="w-2 h-2 rounded bg-teal-700 shrink-0"></span>
                                            )}
                                        </div>
                                        <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed mb-2">
                                            {item.safeMessage}
                                        </p>
                                        <div className="flex items-center gap-2 text-[11px] text-slate-500">
                                            <Clock size={12} />
                                            <span>{formatRelativeTime(item.createdAt)}</span>
                                            {item.relatedEntityType === 'survey' && (
                                                <span className="text-teal-700 font-semibold flex items-center gap-1 ml-auto group-hover:underline">
                                                    확인하기 <ExternalLink size={12} />
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={(e) => handleDismiss(e, item.id)}
                                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200 transition-opacity shrink-0"
                                        title="삭제"
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};
