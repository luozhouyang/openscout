-- name: ListPlatforms :many
SELECT id, name, display_name, enabled, created_at
FROM platforms
ORDER BY name ASC, id ASC;

-- name: GetPlatform :one
SELECT id, name, display_name, enabled, created_at
FROM platforms
WHERE id = ?;

-- name: CreatePlatform :exec
INSERT INTO platforms (id, name, display_name, enabled, created_at)
VALUES (?, ?, ?, ?, ?);

-- name: SetPlatformEnabled :execrows
UPDATE platforms SET enabled = ? WHERE id = ?;

-- name: UpdatePlatformDisplayName :execrows
UPDATE platforms SET display_name = ? WHERE id = ?;
