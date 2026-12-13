variable "aws_region" {
  description = "AWS region for EC2, S3 backups, and SSM Parameter Store."
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Project prefix for AWS resource names."
  type        = string
  default     = "hra-citas-v2"
}

variable "environment" {
  description = "Deployment environment label (e.g. prod, beta)."
  type        = string
  default     = "prod"
}

variable "domain_name" {
  description = "Primary public domain served behind Cloudflare Tunnel."
  type        = string
  default     = "hracitas.app"
}

variable "instance_type" {
  description = "EC2 instance type (t3.small Free-Tier-eligible x86_64: 2 vCPU, 2 GiB RAM + 2 GiB swap, ~$21/mo)."
  type        = string
  default     = "t3.small"
}

variable "root_volume_size_gb" {
  description = "Encrypted gp3 EBS root volume size in GiB."
  type        = number
  default     = 30
}

variable "git_repo_url" {
  description = "HTTPS Git repository URL cloned on the EC2 host."
  type        = string
  default     = "https://github.com/paulbellido0990/hra-citas-v2.git"
}

variable "git_branch" {
  description = "Git branch checked out on the EC2 host."
  type        = string
  default     = "deploy/cloudflare-aws-prep"
}

variable "cloudflare_tunnel_token" {
  description = "Cloudflare Tunnel connector token (passed via TF_VAR_cloudflare_tunnel_token; never commit)."
  type        = string
  sensitive   = true
}

variable "enable_synthetic_seed" {
  description = "Run idempotent synthetic HRA baseline seed on initial bootstrap."
  type        = bool
  default     = true
}

variable "budget_limit_usd" {
  description = "Monthly AWS Budgets alert threshold in USD."
  type        = number
  default     = 50
}

variable "alert_email" {
  description = "Optional email address to receive AWS Budgets threshold alerts (leave empty to skip)."
  type        = string
  default     = ""
}
