package auth

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/LanceHE6/rackops/internal/model"
)

type contextKey string

const UserContextKey = contextKey("user_claims")

// UserLoader 用于中间件按用户 ID 实时校验账号状态、角色与会话版本
type UserLoader func(id int64) (*model.User, error)

type Claims struct {
	UserID       int64              `json:"user_id"`
	Username     string             `json:"username"`
	Role         model.Role         `json:"role"`
	TokenVersion int64              `json:"token_version,omitempty"`
	Permissions  []model.Permission `json:"permissions,omitempty"`
	jwt.RegisteredClaims
}

// HasPermission 判断当前会话是否具备指定模块权限
func (c *Claims) HasPermission(perm model.Permission) bool {
	if c == nil {
		return false
	}
	if c.Username == "admin" {
		return true
	}
	perms := c.Permissions
	if perms == nil {
		perms = model.DefaultPermissionsForRole(c.Role)
	}
	for _, p := range perms {
		if p == perm {
			return true
		}
	}
	return false
}

func GenerateToken(user *model.User, jwtSecret []byte, duration time.Duration) (string, error) {
	tv := user.TokenVersion
	if tv <= 0 {
		tv = 1
	}
	claims := Claims{
		UserID:       user.ID,
		Username:     user.Username,
		Role:         user.Role,
		TokenVersion: tv,
		Permissions:  user.EffectivePermissions(),
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(duration)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "rackops",
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(jwtSecret)
}

func ParseToken(tokenStr string, jwtSecret []byte) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return jwtSecret, nil
	})
	if err != nil {
		return nil, err
	}
	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}
	return nil, errors.New("invalid token")
}

func AuthMiddleware(jwtSecret []byte, loaders ...UserLoader) func(http.Handler) http.Handler {
	var loader UserLoader
	if len(loaders) > 0 {
		loader = loaders[0]
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			tokenStr := ""
			authHeader := r.Header.Get("Authorization")
			if strings.HasPrefix(authHeader, "Bearer ") {
				tokenStr = strings.TrimPrefix(authHeader, "Bearer ")
			} else if cookie, err := r.Cookie("rackops_token"); err == nil {
				tokenStr = cookie.Value
			} else if queryToken := r.URL.Query().Get("token"); queryToken != "" {
				// 支持 WebSocket 握手时 URL 参数传递 token
				tokenStr = queryToken
			}

			if tokenStr == "" {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}

			claims, err := ParseToken(tokenStr, jwtSecret)
			if err != nil {
				http.Error(w, `{"error":"invalid or expired token"}`, http.StatusUnauthorized)
				return
			}

			// 若配置了 UserLoader，则实时校验账号启用状态与会话版本，并刷新最新角色与权限
			if loader != nil {
				user, err := loader(claims.UserID)
				if err != nil || user == nil {
					http.Error(w, `{"error":"account not found or session revoked"}`, http.StatusUnauthorized)
					return
				}
				if !user.Enabled {
					http.Error(w, `{"error":"账号已被禁用"}`, http.StatusForbidden)
					return
				}
				// 兼容早期未携带 token_version 的旧 Token（默认按 1 校验）
				claimTV := claims.TokenVersion
				if claimTV <= 0 {
					claimTV = 1
				}
				if user.TokenVersion != claimTV {
					http.Error(w, `{"error":"登录状态已失效，请重新登录"}`, http.StatusUnauthorized)
					return
				}
				claims.Username = user.Username
				claims.Role = user.Role
				claims.TokenVersion = user.TokenVersion
				claims.Permissions = user.EffectivePermissions()
			}

			ctx := context.WithValue(r.Context(), UserContextKey, claims)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func RequireRole(role model.Role) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := r.Context().Value(UserContextKey).(*Claims)
			if !ok || claims == nil {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			if role == model.RoleAdmin && claims.Role != model.RoleAdmin {
				http.Error(w, `{"error":"forbidden: admin required"}`, http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RequirePermission 细粒度模块权限校验中间件
func RequirePermission(perm model.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := r.Context().Value(UserContextKey).(*Claims)
			if !ok || claims == nil {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			if !claims.HasPermission(perm) {
				http.Error(w, `{"error":"forbidden: missing permission `+string(perm)+`"}`, http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func GetUserClaims(r *http.Request) *Claims {
	claims, _ := r.Context().Value(UserContextKey).(*Claims)
	return claims
}
