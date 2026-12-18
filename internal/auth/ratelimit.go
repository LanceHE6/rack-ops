package auth

import (
	"sync"
	"time"
)

type loginAttemptState struct {
	failures    int
	windowStart time.Time
	lockedUntil time.Time
}

// LoginRateLimiter 基于内存滑动窗口的登录防爆破限流器
type LoginRateLimiter struct {
	mu           sync.Mutex
	entries      map[string]*loginAttemptState
	maxFailures  int
	window       time.Duration
	lockDuration time.Duration
}

func NewLoginRateLimiter(maxFailures int, window, lockDuration time.Duration) *LoginRateLimiter {
	if maxFailures <= 0 {
		maxFailures = 5
	}
	if window <= 0 {
		window = 15 * time.Minute
	}
	if lockDuration <= 0 {
		lockDuration = 5 * time.Minute
	}
	return &LoginRateLimiter{
		entries:      make(map[string]*loginAttemptState),
		maxFailures:  maxFailures,
		window:       window,
		lockDuration: lockDuration,
	}
}

// Check 检查指定 key 是否允许尝试登录；若被锁定则返回剩余锁定时间
func (l *LoginRateLimiter) Check(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	st, ok := l.entries[key]
	if !ok {
		return true, 0
	}
	if !st.lockedUntil.IsZero() && now.Before(st.lockedUntil) {
		return false, st.lockedUntil.Sub(now)
	}
	if !st.lockedUntil.IsZero() && !now.Before(st.lockedUntil) {
		delete(l.entries, key)
		return true, 0
	}
	if now.Sub(st.windowStart) > l.window {
		delete(l.entries, key)
		return true, 0
	}
	return true, 0
}

// RecordFailure 记录一次登录失败
func (l *LoginRateLimiter) RecordFailure(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	// 简单清理过期条目，避免极端情况内存增长
	if len(l.entries) > 2048 {
		for k, v := range l.entries {
			if (!v.lockedUntil.IsZero() && now.After(v.lockedUntil)) || now.Sub(v.windowStart) > l.window {
				delete(l.entries, k)
			}
		}
	}

	st, ok := l.entries[key]
	if !ok || now.Sub(st.windowStart) > l.window {
		st = &loginAttemptState{windowStart: now}
		l.entries[key] = st
	}
	st.failures++
	if st.failures >= l.maxFailures {
		st.lockedUntil = now.Add(l.lockDuration)
	}
}

// Reset 登录成功后清空失败计数
func (l *LoginRateLimiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, key)
}
