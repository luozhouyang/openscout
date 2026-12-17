-- name: CountProducts :one
SELECT count(*) FROM products;

-- name: ListProducts :many
SELECT id, canonical_name, description, category_id, product_type, attributes_json,
       status, decision, merged_into_id, notes, created_at, updated_at
FROM products
ORDER BY updated_at DESC, id ASC
LIMIT ? OFFSET ?;

-- name: GetProduct :one
SELECT id, canonical_name, description, category_id, product_type, attributes_json,
       status, decision, merged_into_id, notes, created_at, updated_at
FROM products
WHERE id = ?;

-- name: CreateProduct :exec
INSERT INTO products (
    id, canonical_name, description, category_id, product_type, attributes_json,
    status, decision, merged_into_id, notes, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
