locals {
  name_prefix        = "${var.project_name}-${var.environment}"
  is_arm64           = can(regex("^(t4g|m6g|m7g|c6g|c7g|r6g|r7g|a1)\\.", var.instance_type))
  ami_architecture   = local.is_arm64 ? "arm64" : "x86_64"
  ami_name_pattern   = local.is_arm64 ? "ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-arm64-server-*" : "ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"
  ssm_tunnel_param   = "/${var.project_name}/${var.environment}/cloudflare_tunnel_token"
  ssm_parameter_path = "/${var.project_name}/${var.environment}/*"
}

data "aws_caller_identity" "current" {}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = [local.ami_name_pattern]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }

  filter {
    name   = "architecture"
    values = [local.ami_architecture]
  }
}

resource "random_id" "bucket_suffix" {
  byte_length = 4
}

# Private encrypted S3 bucket for daily off-host PostgreSQL backups.
resource "aws_s3_bucket" "backups" {
  bucket        = "${local.name_prefix}-backups-${random_id.bucket_suffix.hex}"
  force_destroy = false
}

resource "aws_s3_bucket_public_access_block" "backups" {
  bucket                  = aws_s3_bucket.backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "backups" {
  bucket = aws_s3_bucket.backups.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id

  rule {
    id     = "expire-old-backups"
    status = "Enabled"

    filter {}

    expiration {
      days = 30
    }

    noncurrent_version_expiration {
      noncurrent_days = 14
    }
  }
}

# Store Cloudflare Tunnel token encrypted in SSM Parameter Store (Standard tier = $0).
resource "aws_ssm_parameter" "cloudflare_tunnel_token" {
  name        = local.ssm_tunnel_param
  description = "Cloudflare Tunnel connector token for ${var.domain_name}"
  type        = "SecureString"
  value       = var.cloudflare_tunnel_token
}

# Zero-ingress Security Group: all inbound traffic is blocked; web enters via outbound Cloudflare Tunnel
# and administration uses AWS SSM Session Manager (no port 22, 80, or 443 exposed).
resource "aws_security_group" "app" {
  name        = "${local.name_prefix}-zero-ingress-sg"
  description = "Zero inbound ports; outbound-only for Cloudflare Tunnel, SSM, Docker pulls, and S3 backups."
  vpc_id      = data.aws_vpc.default.id

  egress {
    description      = "Outbound HTTPS/DNS/Tunnel traffic"
    from_port        = 0
    to_port          = 0
    protocol         = "-1"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
}

# Minimum-privilege IAM role for EC2 (SSM Session Manager + read tunnel token + S3 backup uploads).
resource "aws_iam_role" "ec2" {
  name = "${local.name_prefix}-ec2-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "ec2.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "app_runtime" {
  name = "${local.name_prefix}-runtime-policy"
  role = aws_iam_role.ec2.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ReadCloudflareTunnelToken"
        Effect = "Allow"
        Action = [
          "ssm:GetParameter",
          "ssm:GetParametersByPath"
        ]
        Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.ssm_parameter_path}"
      },
      {
        Sid    = "BackupBucketAccess"
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:GetObject",
          "s3:ListBucket"
        ]
        Resource = [
          aws_s3_bucket.backups.arn,
          "${aws_s3_bucket.backups.arn}/*"
        ]
      }
    ]
  })
}

resource "aws_iam_instance_profile" "ec2" {
  name = "${local.name_prefix}-ec2-profile"
  role = aws_iam_role.ec2.name
}

resource "aws_instance" "app" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = var.instance_type
  subnet_id                   = data.aws_subnets.default.ids[0]
  vpc_security_group_ids      = [aws_security_group.app.id]
  iam_instance_profile        = aws_iam_instance_profile.ec2.name
  associate_public_ip_address = true

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.root_volume_size_gb
    encrypted             = true
    delete_on_termination = true
  }

  user_data = templatefile("${path.module}/templates/user_data.sh.tftpl", {
    aws_region            = var.aws_region
    domain_name           = var.domain_name
    git_repo_url          = var.git_repo_url
    git_branch            = var.git_branch
    ssm_tunnel_param      = local.ssm_tunnel_param
    backup_bucket         = aws_s3_bucket.backups.bucket
    enable_synthetic_seed = var.enable_synthetic_seed
  })

  user_data_replace_on_change = false

  tags = {
    Name = "${local.name_prefix}-app"
  }

  depends_on = [
    aws_ssm_parameter.cloudflare_tunnel_token,
    aws_iam_role_policy.app_runtime,
    aws_iam_role_policy_attachment.ssm_core,
  ]
}

resource "aws_budgets_budget" "monthly_cost" {
  count        = var.alert_email != "" ? 1 : 0
  name         = "${local.name_prefix}-monthly-budget"
  budget_type  = "COST"
  limit_amount = tostring(var.budget_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 50
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 85
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
}
